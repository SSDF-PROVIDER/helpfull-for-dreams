import type { Pool } from "pg";
import type { Db } from "./db-types";
import { appendAudit } from "./audit";
import { getKeys } from "./crypto";
import type { Keys } from "./crypto";
import type { Action, Role } from "./permissions";
import { DAY_MS } from "./time";
import { withTransaction } from "./tx";

/**
 * The two-person rule (plan section 1). One person asks, a DIFFERENT person approves, and only then
 * does the action run. "Different" is checked on person_id, so one person holding two roles or two
 * accounts counts once. The database also refuses an approval by the person who asked.
 *
 * One-owner mode (requirements v1.1): when NO OTHER person holds a role that may give the second step, the person who
 * asked may give it themselves. It is recorded as done alone ("twoperson.approved_alone"), and it ends by itself once
 * a second person with that role has finished setting up. The database checks the same thing (sole_holder()).
 */
export interface KindDef {
  description: string;
  /** Roles that may ask / approve. The person must hold one of them. */
  initiators: readonly Role[];
  approvers: readonly Role[];
  /** The permission-matrix action this belongs to (a test keeps the two in step). */
  matrix: Action;
}

export const KINDS = {
  "staff.create_sponsor": { description: "Create a sponsor", initiators: ["owner"], approvers: ["owner"], matrix: "staff.create_and_settings" },
  "staff.create_volunteer": { description: "Invite a volunteer (pays approved amounts only)", initiators: ["owner"], approvers: ["owner"], matrix: "staff.create_and_settings" },
  "staff.create_admin": { description: "Create an admin", initiators: ["owner"], approvers: ["owner"], matrix: "staff.create_and_settings" },
  "staff.create_reviewer": { description: "Invite a reviewer (advises on the claims a sponsor gives them)", initiators: ["owner"], approvers: ["owner"], matrix: "staff.create_and_settings" },
  "approver.create": { description: "Create an approver", initiators: ["sponsor"], approvers: ["sponsor"], matrix: "approvers.manage" },
  "approver.raise_limit": { description: "Raise an approver's limit or daily cap, health-clear them, or renew their term", initiators: ["sponsor"], approvers: ["sponsor"], matrix: "approvers.manage" },
  "approver.deactivate": { description: "Deactivate an approver", initiators: ["sponsor"], approvers: ["sponsor"], matrix: "approvers.manage" },
  "staff.deactivate": { description: "Deactivate a sponsor or admin", initiators: ["owner"], approvers: ["owner"], matrix: "staff.create_and_settings" },
  "settings.global": { description: "Change a global setting", initiators: ["owner"], approvers: ["owner"], matrix: "staff.create_and_settings" },
  "student.edit_name": { description: "Change a student's name", initiators: ["admin"], approvers: ["admin", "sponsor"], matrix: "student.edit_name" },
  "category.change": { description: "Add, change, retire or restore a category", initiators: ["sponsor"], approvers: ["sponsor"], matrix: "rules.manage" },
  "rules.change": { description: "Change rules, caps or thresholds", initiators: ["sponsor"], approvers: ["sponsor"], matrix: "rules.manage" },
  "limit.raise_daily_payment": { description: "Raise the daily payment limit", initiators: ["sponsor"], approvers: ["sponsor"], matrix: "rules.manage" },
  "writeoff": { description: "Write off money never accounted for", initiators: ["sponsor"], approvers: ["sponsor"], matrix: "money.refund_writeoff_reconcile" },
  "refund": { description: "Refund or reverse money above the threshold", initiators: ["sponsor"], approvers: ["sponsor"], matrix: "money.refund_writeoff_reconcile" },
  "reconciliation.signoff": { description: "Sign off a reconciliation mismatch", initiators: ["sponsor"], approvers: ["sponsor"], matrix: "money.refund_writeoff_reconcile" },
  "payments.resume": { description: "Resume payments after a pause", initiators: ["sponsor"], approvers: ["sponsor"], matrix: "payments.resume" },
} as const satisfies Record<string, KindDef>;
export type Kind = keyof typeof KINDS;

/** A request left unanswered for this long expires and must be asked again. */
export const PENDING_TTL_MS = 7 * DAY_MS;

export class TwoPersonError extends Error {
  constructor(
    public code: "same_person" | "not_authorized_to_initiate" | "not_authorized_to_approve" | "unknown_action" | "not_pending" | "expired" | "unknown_kind",
    message: string,
  ) {
    super(message);
    this.name = "TwoPersonError";
  }
}

/** For checks that are not a request/approve flow, such as "the confirmer is not the person who recorded it". */
export function assertDistinctPersons(first: string, second: string, what = "This action"): void {
  if (first === second) throw new TwoPersonError("same_person", `${what} needs a second, different person`);
}

/** True when this person holds one of `roles` and nobody else (active) does: they may give a second step alone. */
export async function soleHolder(db: Db, personId: string, roles: readonly Role[]): Promise<boolean> {
  return (await db.query<{ ok: boolean }>("SELECT sole_holder($1, $2::user_role[]) AS ok", [personId, roles])).rows[0]!.ok;
}

/** Like assertDistinctPersons, but lets the only holder of `roles` do both steps (one-owner mode). Returns true when they did. */
export async function assertSecondPerson(db: Db, first: string, second: string, roles: readonly Role[], what = "This action"): Promise<boolean> {
  if (first !== second) return false;
  if (await soleHolder(db, second, roles)) return true;
  assertDistinctPersons(first, second, what);
  return false;
}

/** Refunds and the like need a second person only above a threshold (in paise). */
export const needsSecondPerson = (amountPaise: number, thresholdPaise: number): boolean => amountPaise > thresholdPaise;

async function activeRoles(db: Db, personId: string): Promise<Role[]> {
  const { rows } = await db.query<{ role: Role }>("SELECT role FROM users WHERE person_id = $1 AND status = 'active'", [personId]);
  return rows.map((r) => r.role);
}
const holdsAny = (have: readonly Role[], need: readonly Role[]) => have.some((r) => need.includes(r));

/** Throws unless the person holds a role that may ask for this kind of action. */
export async function assertMayInitiate(db: Db, kind: Kind, personId: string): Promise<void> {
  const def = KINDS[kind] as KindDef | undefined;
  if (!def) throw new TwoPersonError("unknown_kind", `Unknown action ${kind}`);
  if (!holdsAny(await activeRoles(db, personId), def.initiators)) {
    throw new TwoPersonError("not_authorized_to_initiate", `Only ${def.initiators.join(" or ")} may ask for: ${def.description}`);
  }
}

export async function requestAction(
  db: Db, p: { kind: Kind; initiatedBy: string; subject?: string; payload?: Record<string, unknown>; reason?: string }, now = new Date(), keys: Keys = getKeys(),
): Promise<string> {
  await assertMayInitiate(db, p.kind, p.initiatedBy);
  const { rows } = await db.query<{ id: string }>(
    "INSERT INTO two_person_actions (kind, subject, payload, reason, initiated_by, initiated_at, expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id",
    [p.kind, p.subject ?? null, JSON.stringify(p.payload ?? {}), p.reason ?? null, p.initiatedBy, now, new Date(now.getTime() + PENDING_TTL_MS)],
  );
  await appendAudit(db, { actorPersonId: p.initiatedBy, action: `twoperson.requested`, entityType: "two_person_action", entityId: rows[0]!.id, reason: p.kind }, keys);
  return rows[0]!.id;
}

export interface PendingAction { id: string; kind: Kind; subject: string | null; payload: Record<string, unknown>; reason: string | null; initiatedBy: string }

async function lockPending(db: Db, id: string, now: Date): Promise<PendingAction & { status: string }> {
  const r = (await db.query<{ id: string; kind: Kind; subject: string | null; payload: Record<string, unknown>; reason: string | null; initiated_by: string; status: string; expires_at: Date }>(
    "SELECT id, kind, subject, payload, reason, initiated_by, status, expires_at FROM two_person_actions WHERE id = $1 FOR UPDATE", [id],
  )).rows[0];
  if (!r) throw new TwoPersonError("unknown_action", "Unknown request");
  // Expiry is decided by the clock, so it holds even before the sweep below has marked the row.
  if (r.status === "pending" && r.expires_at <= now) throw new TwoPersonError("expired", "This request expired. Ask again.");
  if (r.status !== "pending") throw new TwoPersonError("not_pending", `This request is already ${r.status}`);
  return { id: r.id, kind: r.kind, subject: r.subject, payload: r.payload, reason: r.reason, initiatedBy: r.initiated_by, status: r.status };
}

/**
 * The second person approves. `execute` runs in the SAME transaction, so the action and its approval
 * succeed or fail together, and the action can run only once.
 */
export async function approveAndExecute<T>(
  pool: Pool, p: { id: string; approvedBy: string }, execute: (db: Db, action: PendingAction) => Promise<T>, now = new Date(), keys: Keys = getKeys(),
): Promise<T> {
  return withTransaction(pool, async (db) => {
    const a = await lockPending(db, p.id, now);
    const alone = await assertSecondPerson(db, a.initiatedBy, p.approvedBy, KINDS[a.kind].approvers, KINDS[a.kind].description);
    if (!holdsAny(await activeRoles(db, p.approvedBy), KINDS[a.kind].approvers)) {
      throw new TwoPersonError("not_authorized_to_approve", `Only ${KINDS[a.kind].approvers.join(" or ")} may approve: ${KINDS[a.kind].description}`);
    }
    const result = await execute(db, a);
    await db.query("UPDATE two_person_actions SET status = 'executed', decided_by = $2, decided_at = $3 WHERE id = $1", [a.id, p.approvedBy, now]);
    await appendAudit(db, { actorPersonId: p.approvedBy, action: alone ? "twoperson.approved_alone" : "twoperson.approved", entityType: "two_person_action", entityId: a.id, reason: a.kind }, keys);
    return result;
  });
}

export async function rejectAction(pool: Pool, p: { id: string; rejectedBy: string; reason?: string }, now = new Date(), keys: Keys = getKeys()): Promise<void> {
  await withTransaction(pool, async (db) => {
    const a = await lockPending(db, p.id, now);
    assertDistinctPersons(a.initiatedBy, p.rejectedBy, "Rejecting");
    if (!holdsAny(await activeRoles(db, p.rejectedBy), KINDS[a.kind].approvers)) throw new TwoPersonError("not_authorized_to_approve", "You may not decide this request");
    await db.query("UPDATE two_person_actions SET status = 'rejected', decided_by = $2, decided_at = $3 WHERE id = $1", [a.id, p.rejectedBy, now]);
    await appendAudit(db, { actorPersonId: p.rejectedBy, action: "twoperson.rejected", entityType: "two_person_action", entityId: a.id, reason: p.reason ?? a.kind }, keys);
  });
}

/** The person who asked can withdraw the request. */
export async function cancelAction(pool: Pool, p: { id: string; cancelledBy: string }, now = new Date(), keys: Keys = getKeys()): Promise<void> {
  await withTransaction(pool, async (db) => {
    const a = await lockPending(db, p.id, now);
    if (a.initiatedBy !== p.cancelledBy) throw new TwoPersonError("not_authorized_to_initiate", "Only the person who asked can cancel");
    await db.query("UPDATE two_person_actions SET status = 'cancelled', cancelled_at = $2 WHERE id = $1", [a.id, now]);
    await appendAudit(db, { actorPersonId: p.cancelledBy, action: "twoperson.cancelled", entityType: "two_person_action", entityId: a.id, reason: a.kind }, keys);
  });
}

/** Open requests a given person could approve: never their own, unless nobody else may approve it (one-owner mode). */
export async function pendingFor(db: Db, personId: string, now = new Date()): Promise<(PendingAction & { initiatedAt: Date })[]> {
  const roles = await activeRoles(db, personId);
  const { rows } = await db.query<{ id: string; kind: Kind; subject: string | null; payload: Record<string, unknown>; reason: string | null; initiated_by: string; initiated_at: Date }>(
    "SELECT id, kind, subject, payload, reason, initiated_by, initiated_at FROM two_person_actions WHERE status = 'pending' AND expires_at > $1 ORDER BY initiated_at", [now],
  );
  const mine = new Map<Kind, boolean>();
  const may = async (r: { kind: Kind; initiated_by: string }) => {
    const approvers = KINDS[r.kind]?.approvers ?? [];
    if (!holdsAny(roles, approvers)) return false;
    if (r.initiated_by !== personId) return true;
    if (!mine.has(r.kind)) mine.set(r.kind, await soleHolder(db, personId, approvers));
    return mine.get(r.kind)!;
  };
  const allowed = [];
  for (const r of rows) if (await may(r)) allowed.push(r);
  return allowed.map((r) => ({ id: r.id, kind: r.kind, subject: r.subject, payload: r.payload, reason: r.reason, initiatedBy: r.initiated_by, initiatedAt: r.initiated_at }));
}

/** Marks requests nobody answered in time as expired. Run daily (the scheduled-jobs issue wires it in). */
export async function expireStaleActions(db: Db, now = new Date()): Promise<number> {
  const r = await db.query("UPDATE two_person_actions SET status = 'expired' WHERE status = 'pending' AND expires_at <= $1 RETURNING id", [now]);
  return r.rows.length;
}
