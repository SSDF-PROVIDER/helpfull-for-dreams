import { APPROVING_STATUSES } from "./claim-status";
import type { Pool } from "pg";
import { appendAudit } from "./audit";
import { getKeys } from "./crypto";
import type { Keys } from "./crypto";
import { CURRENT_CONFIDENTIALITY, confidentialityStatus } from "./confidentiality";
import type { Db } from "./db-types";
import { getDelivery } from "./delivery";
import type { Delivery } from "./delivery";
import { DomainError } from "./domain-error";
import { parseEnv } from "./env";
import { isEmail, normalizeEmail } from "./identity";
import { rupeesText } from "./money";
import { notifyRole } from "./notifications";
import { displayName, getFields } from "./personal-data";
import { revokeAllSessions } from "./sessions";
import { currentRuleSet } from "./settings";
import { issueInvite, prepareStaffPerson } from "./staff-auth";
import { DAY_MS, startOfIstDay } from "./time";
import { withTransaction } from "./tx";
import { approveAndExecute, assertMayInitiate, requestAction } from "./two-person";
import type { PendingAction } from "./two-person";

/**
 * Approvers, managed by sponsors (issue #46, plan v0 sections 1, 5, 13.3).
 *
 * - A sponsor proposes an approver with a LIMIT (the most one claim may be approved for) and a DAILY CAP (the most they may
 *   approve in an Indian day; `approver_daily_cap_paise` [Rs 50,000] by default); a second sponsor approves, and only then
 *   is the invite issued. The term is one year.
 * - Anything that widens what an approver may do needs two sponsors too: a higher limit or cap, health clearance, a new
 *   term. Narrowing (a lower limit or cap, taking health clearance away) is done by one sponsor at once.
 * - Health-cleared approvers (at most 2) are the only ones who see health claims.
 * - A conflict keeps an approver away from one student's claims.
 * - Pausing (one sponsor, or automatic after 14 days with no activity and an empty queue) and deactivating (two sponsors)
 *   send the approver's open claims back to round-robin (#48). A deactivated approver is signed out and stays deactivated.
 * - `assertMayApprove` is the server's check before any approval: active, in term, within the limit and the daily cap.
 */
export class ApproverError extends DomainError {
  constructor(code: "invalid" | "not_found" | "not_approver" | "already_approver" | "not_active" | "term_ended" | "over_limit" | "over_daily_cap" | "health_full" | "no_change" | "already_deactivated" | "conflict_exists", message: string, details?: Record<string, unknown>) {
    super(code, message, { invalid: 400, not_found: 404, not_approver: 404, already_approver: 409, not_active: 409, term_ended: 409, over_limit: 403, over_daily_cap: 403, health_full: 409, no_change: 400, already_deactivated: 409, conflict_exists: 409 }[code], details);
  }
}

/** At most this many approvers are health-cleared (plan: 1-2 people). */
export const MAX_HEALTH_CLEARED = 2;
/** No activity for this long, with an empty queue, pauses an approver. */
export const INACTIVE_DAYS = 14;
/** Claims waiting on the approver they are assigned to. */
export const OPEN_QUEUE = ["awaiting_approver", "flagged", "info_requested", "appealed", "awaiting_second_approval", "bill_submitted"] as const;

export interface Approver {
  personId: string; name: string | null; limitPaise: number; dailyCapPaise: number; healthCleared: boolean;
  status: "active" | "paused" | "deactivated"; pauseReason: string | null; termUntil: Date; lastActiveAt: Date; createdAt: Date;
}
interface Row {
  person_id: string; limit_paise: string; daily_cap_paise: string; health_cleared: boolean; status: Approver["status"]; pause_reason: string | null;
  term_until: Date; last_active_at: Date; created_at: Date;
}
const toApprover = (r: Row, name: string | null = null): Approver => ({
  personId: r.person_id, name, limitPaise: Number(r.limit_paise), dailyCapPaise: Number(r.daily_cap_paise), healthCleared: r.health_cleared,
  status: r.status, pauseReason: r.pause_reason, termUntil: r.term_until, lastActiveAt: r.last_active_at, createdAt: r.created_at,
});

export async function getApprover(db: Db, personId: string, o: { lock?: boolean } = {}): Promise<Approver | null> {
  const r = (await db.query<Row>(`SELECT * FROM approvers WHERE person_id = $1${o.lock ? " FOR UPDATE" : ""}`, [personId])).rows[0];
  return r ? toApprover(r) : null;
}

/**
 * For sponsors: every approver, with name, open queue, what they approved today, and when they accepted the confidentiality agreement in
 * force (null: not yet, or only an older version, so they cannot open claims until they do).
 */
export async function listApprovers(db: Db, now = new Date(), keys: Keys = getKeys()): Promise<(Approver & { openClaims: number; approvedTodayPaise: number; agreementAcceptedAt: Date | null })[]> {
  const { rows } = await db.query<Row>("SELECT * FROM approvers ORDER BY status, created_at");
  const out = [];
  for (const r of rows) {
    const name = (await getFields(db, r.person_id, ["name"], keys).catch(() => ({ name: null }))).name;
    const agreed = await confidentialityStatus(db, r.person_id);
    out.push({
      ...toApprover(r, name), openClaims: await openClaimsOf(db, r.person_id), approvedTodayPaise: await approvedToday(db, r.person_id, now),
      agreementAcceptedAt: agreed?.version === CURRENT_CONFIDENTIALITY ? agreed.acceptedAt : null,
    });
  }
  return out;
}

/** One year on: the same date next year. */
const oneYearFrom = (d: Date): Date => { const x = new Date(d); x.setUTCFullYear(x.getUTCFullYear() + 1); return x; };

const amountProblem = (what: string, v: unknown): string | null =>
  v === undefined ? null : Number.isSafeInteger(v) && (v as number) > 0 && (v as number) <= 1_000_000_000 ? null : `${what}: a positive amount in paise`;

async function healthClearedCount(db: Db, except?: string): Promise<number> {
  return (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM approvers WHERE health_cleared AND status <> 'deactivated' AND person_id IS DISTINCT FROM $1", [except ?? null])).rows[0]!.n;
}

/** One-sponsor actions (narrowing a change, pause, resume, conflicts) still need an active sponsor. */
async function assertSponsor(db: Db, personId: string): Promise<void> {
  const r = await db.query("SELECT 1 FROM users WHERE person_id = $1 AND role = 'sponsor' AND status = 'active'", [personId]);
  if (r.rows.length === 0) throw new ApproverError("not_active", "Only an active sponsor can do this");
}

// ---------- creating ----------

/** A sponsor proposes a new approver. The person is stored now (encrypted); a second sponsor approves before any invite exists. */
export async function proposeApprover(
  pool: Pool, p: { proposedBy: string; name: string; email: string; limitPaise: number; dailyCapPaise?: number; healthCleared?: boolean }, now = new Date(), keys: Keys = getKeys(),
): Promise<string> {
  await assertMayInitiate(pool, "approver.create", p.proposedBy);
  const email = normalizeEmail(p.email ?? "");
  const problems = [amountProblem("limit", p.limitPaise ?? 0), amountProblem("daily cap", p.dailyCapPaise)].filter((x): x is string => x !== null);
  if (!p.name?.trim() || p.name.length > 120) problems.push("Enter the person's name");
  if (!isEmail(email)) problems.push("Enter a valid email address");
  if (problems.length > 0) throw new ApproverError("invalid", "The approver has mistakes", { problems });
  return withTransaction(pool, async (db) => {
    const dailyCapPaise = p.dailyCapPaise ?? (await currentRuleSet(db)).values.approver_daily_cap_paise;
    const personId = await prepareStaffPerson(db, { name: p.name.trim(), email }, keys);
    if (await getApprover(db, personId)) throw new ApproverError("already_approver", "This person is already an approver");
    if (p.healthCleared && (await healthClearedCount(db)) >= MAX_HEALTH_CLEARED) throw new ApproverError("health_full", `At most ${MAX_HEALTH_CLEARED} approvers are health-cleared`);
    return requestAction(db, {
      kind: "approver.create", initiatedBy: p.proposedBy, subject: personId,
      payload: { personId, limitPaise: p.limitPaise, dailyCapPaise, healthCleared: p.healthCleared === true },
      reason: `limit Rs ${rupeesText(p.limitPaise)}, daily cap Rs ${rupeesText(dailyCapPaise)}${p.healthCleared ? ", health-cleared" : ""}`,
    }, now, keys);
  });
}

/** The second sponsor approves: the approver exists (term one year) and the invite is issued, shown and emailed. */
export async function approveApproverCreation(
  pool: Pool, p: { id: string; approvedBy: string }, deps: { delivery?: Delivery } = {}, now = new Date(), keys: Keys = getKeys(),
): Promise<{ link: string; expiresAt: Date; emailed: boolean }> {
  const out = await approveAndExecute(pool, p, async (db, a: PendingAction) => {
    const { personId, limitPaise, dailyCapPaise, healthCleared } = a.payload as { personId: string; limitPaise: number; dailyCapPaise: number; healthCleared: boolean };
    if (await getApprover(db, personId)) throw new ApproverError("already_approver", "This person is already an approver");
    if (healthCleared && (await healthClearedCount(db)) >= MAX_HEALTH_CLEARED) throw new ApproverError("health_full", `At most ${MAX_HEALTH_CLEARED} approvers are health-cleared`);
    await db.query(
      `INSERT INTO approvers (person_id, limit_paise, daily_cap_paise, health_cleared, term_until, last_active_at, created_by, approved_by, created_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$6,$6)`,
      [personId, limitPaise, dailyCapPaise, healthCleared, oneYearFrom(now), now, a.initiatedBy, p.approvedBy],
    );
    await appendAudit(db, { actorPersonId: p.approvedBy, actorRole: "sponsor", action: "approver.created", entityType: "approver", entityId: personId, subjectPersonId: personId, reason: a.reason }, keys);
    const inv = await issueInvite(db, { personId, roles: ["approver"], invitedBy: a.initiatedBy }, {}, now, keys);
    return { personId, ...inv };
  }, now, keys);
  const link = `${parseEnv().PUBLIC_BASE_URL}/staff/accept?token=${out.token}`;
  let emailed = false;
  try {
    const email = (await getFields(pool, out.personId, ["email"], keys)).email;
    if (email) {
      await (deps.delivery ?? getDelivery()).send({ channel: "email", to: email, subject: "You are invited to approve claims for SSDF", body: `You have been invited to approve claims for SSDF. Set up your account here (the link works once and expires in 3 days): ${link}` });
      emailed = true;
    }
  } catch { /* the sponsor still has the link on screen */ }
  return { link, expiresAt: out.expiresAt, emailed };
}

// ---------- changing ----------

export interface ApproverChanges { limitPaise?: number; dailyCapPaise?: number; healthCleared?: boolean; renewTerm?: boolean }

/** Whether a change widens what the approver may do (then two sponsors are needed). */
export const widens = (a: Pick<Approver, "limitPaise" | "dailyCapPaise" | "healthCleared">, c: ApproverChanges): boolean =>
  (c.limitPaise !== undefined && c.limitPaise > a.limitPaise) || (c.dailyCapPaise !== undefined && c.dailyCapPaise > a.dailyCapPaise)
  || (c.healthCleared === true && !a.healthCleared) || c.renewTerm === true;

async function applyChanges(db: Db, personId: string, c: ApproverChanges, by: { personId: string; reason: string; secondBy?: string }, now: Date, keys: Keys): Promise<Approver> {
  const a = await getApprover(db, personId, { lock: true });
  if (!a) throw new ApproverError("not_approver", "That person is not an approver");
  if (a.status === "deactivated") throw new ApproverError("already_deactivated", "This approver is deactivated");
  if (c.healthCleared === true && !a.healthCleared && (await healthClearedCount(db, personId)) >= MAX_HEALTH_CLEARED) throw new ApproverError("health_full", `At most ${MAX_HEALTH_CLEARED} approvers are health-cleared`);
  const termUntil = c.renewTerm ? oneYearFrom(a.termUntil > now ? a.termUntil : now) : a.termUntil;
  await db.query(
    "UPDATE approvers SET limit_paise = $2, daily_cap_paise = $3, health_cleared = $4, term_until = $5, updated_at = $6 WHERE person_id = $1",
    [personId, c.limitPaise ?? a.limitPaise, c.dailyCapPaise ?? a.dailyCapPaise, c.healthCleared ?? a.healthCleared, termUntil, now],
  );
  const words = [
    c.limitPaise !== undefined && `limit Rs ${rupeesText(a.limitPaise)} -> Rs ${rupeesText(c.limitPaise)}`,
    c.dailyCapPaise !== undefined && `daily cap Rs ${rupeesText(a.dailyCapPaise)} -> Rs ${rupeesText(c.dailyCapPaise)}`,
    c.healthCleared !== undefined && `health-cleared ${a.healthCleared} -> ${c.healthCleared}`,
    c.renewTerm && `term renewed to ${termUntil.toISOString().slice(0, 10)}`,
  ].filter(Boolean).join("; ");
  await appendAudit(db, { actorPersonId: by.secondBy ?? by.personId, actorRole: "sponsor", action: "approver.changed", entityType: "approver", entityId: personId, subjectPersonId: personId, reason: `${words}: ${by.reason}${by.secondBy ? ` (asked by ${by.personId})` : ""}` }, keys);
  // Health clearance taken away: their health claims go back to round-robin.
  if (c.healthCleared === false && a.healthCleared) await returnQueue(db, personId, now, { onlyHealth: true });
  return (await getApprover(db, personId))!;
}

/**
 * A sponsor changes an approver's limit, daily cap, health clearance or term. Narrowing applies at once; anything that widens
 * it waits for a second sponsor (kind approver.raise_limit).
 */
export async function changeApprover(
  pool: Pool, p: { sponsorPersonId: string; approverPersonId: string; changes: ApproverChanges; reason: string }, now = new Date(), keys: Keys = getKeys(),
): Promise<{ done: true; approver: Approver } | { done: false; pendingId: string }> {
  const c = p.changes ?? {};
  const problems = [amountProblem("limit", c.limitPaise), amountProblem("daily cap", c.dailyCapPaise)].filter((x): x is string => x !== null);
  const reason = p.reason?.trim() ?? "";
  if (reason.length < 3 || reason.length > 500) problems.push("Give a reason (3 to 500 characters)");
  if (problems.length > 0) throw new ApproverError("invalid", "The change has mistakes", { problems });
  return withTransaction(pool, async (db) => {
    const a = await getApprover(db, p.approverPersonId, { lock: true });
    if (!a) throw new ApproverError("not_approver", "That person is not an approver");
    const changes: ApproverChanges = {
      ...(c.limitPaise !== undefined && c.limitPaise !== a.limitPaise ? { limitPaise: c.limitPaise } : {}),
      ...(c.dailyCapPaise !== undefined && c.dailyCapPaise !== a.dailyCapPaise ? { dailyCapPaise: c.dailyCapPaise } : {}),
      ...(c.healthCleared !== undefined && c.healthCleared !== a.healthCleared ? { healthCleared: c.healthCleared } : {}),
      ...(c.renewTerm ? { renewTerm: true } : {}),
    };
    if (Object.keys(changes).length === 0) throw new ApproverError("no_change", "Nothing would change");
    if (!widens(a, changes)) {
      await assertSponsor(db, p.sponsorPersonId);
      return { done: true as const, approver: await applyChanges(db, a.personId, changes, { personId: p.sponsorPersonId, reason }, now, keys) };
    }
    if (changes.healthCleared === true && (await healthClearedCount(db, a.personId)) >= MAX_HEALTH_CLEARED) throw new ApproverError("health_full", `At most ${MAX_HEALTH_CLEARED} approvers are health-cleared`);
    const pendingId = await requestAction(db, { kind: "approver.raise_limit", initiatedBy: p.sponsorPersonId, subject: a.personId, payload: { personId: a.personId, changes }, reason }, now, keys);
    return { done: false as const, pendingId };
  });
}

/** The second sponsor approves a change that widens what an approver may do. */
export const approveApproverChange = (pool: Pool, p: { id: string; approvedBy: string }, now = new Date(), keys: Keys = getKeys()) =>
  approveAndExecute(pool, p, async (db, a: PendingAction) => {
    const { personId, changes } = a.payload as { personId: string; changes: ApproverChanges };
    return applyChanges(db, personId, changes, { personId: a.initiatedBy, reason: a.reason ?? "", secondBy: p.approvedBy }, now, keys);
  }, now, keys);

// ---------- pause, resume, deactivate ----------

/** Open claims assigned to the approver. */
export async function openClaimsOf(db: Db, personId: string): Promise<number> {
  return (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM claims WHERE assigned_approver_id = $1 AND status = ANY($2)", [personId, OPEN_QUEUE])).rows[0]!.n;
}

/** The approver's open claims from one student go back to round-robin (a conflict: recorded by a sponsor, or declared by the approver). */
export async function returnStudentClaims(db: Db, approverPersonId: string, studentPersonId: string, why: string, now: Date): Promise<string[]> {
  const { rows } = await db.query<{ id: string }>(
    "UPDATE claims SET assigned_approver_id = NULL, assigned_at = NULL WHERE assigned_approver_id = $1 AND student_person_id = $2 AND status = ANY($3) RETURNING id",
    [approverPersonId, studentPersonId, OPEN_QUEUE],
  );
  await endOpenAssignments(db, rows.map((r) => r.id), "conflict", now);
  for (const r of rows) await db.query("INSERT INTO claim_events (claim_id, kind, actor_role, reason, occurred_at) VALUES ($1,'assignment','system',$2,$3)", [r.id, why, now]);
  return rows.map((r) => r.id);
}

/** Ends the kept assignment records (#48) of claims taken off an approver. */
async function endOpenAssignments(db: Db, claimIds: string[], reason: "unavailable" | "conflict", now: Date): Promise<void> {
  if (claimIds.length > 0) await db.query("UPDATE claim_assignments SET ended_at = $2, end_reason = $3 WHERE claim_id = ANY($1) AND ended_at IS NULL", [claimIds, now, reason]);
}

/** Sends the approver's open claims back to round-robin (#48 assigns them again). Returns their refs. */
export async function returnQueue(db: Db, personId: string, now: Date, o: { onlyHealth?: boolean } = {}): Promise<string[]> {
  const { rows } = await db.query<{ id: string; ref: string }>(
    `UPDATE claims c SET assigned_approver_id = NULL, assigned_at = NULL
      WHERE c.assigned_approver_id = $1 AND c.status = ANY($2)
        AND (NOT $3 OR EXISTS (SELECT 1 FROM category_versions v WHERE v.id = c.category_version_id AND v.health))
      RETURNING c.id, c.ref`, [personId, OPEN_QUEUE, o.onlyHealth === true],
  );
  await endOpenAssignments(db, rows.map((r) => r.id), "unavailable", now);
  for (const r of rows) {
    await db.query("INSERT INTO claim_events (claim_id, kind, actor_role, reason, occurred_at) VALUES ($1,'assignment','system',$2,$3)", [r.id, "returned to round-robin: the approver is no longer available", now]);
  }
  return rows.map((r) => r.ref).sort();
}

async function setPaused(db: Db, a: Approver, reason: string, actor: string | null, now: Date, keys: Keys): Promise<string[]> {
  await db.query("UPDATE approvers SET status = 'paused', pause_reason = $2, updated_at = $3 WHERE person_id = $1", [a.personId, reason, now]);
  await appendAudit(db, { actorPersonId: actor, actorRole: actor ? "sponsor" : "system", action: "approver.paused", entityType: "approver", entityId: a.personId, subjectPersonId: a.personId, reason }, keys);
  return returnQueue(db, a.personId, now);
}

/** A sponsor pauses an approver (no new claims; their open claims go back to round-robin). */
export async function pauseApprover(pool: Pool, p: { sponsorPersonId: string; approverPersonId: string; reason: string }, now = new Date(), keys: Keys = getKeys()): Promise<{ returned: string[] }> {
  const reason = p.reason?.trim() ?? "";
  if (reason.length < 3 || reason.length > 500) throw new ApproverError("invalid", "Give a reason (3 to 500 characters)");
  return withTransaction(pool, async (db) => {
    await assertSponsor(db, p.sponsorPersonId);
    const a = await getApprover(db, p.approverPersonId, { lock: true });
    if (!a) throw new ApproverError("not_approver", "That person is not an approver");
    if (a.status !== "active") throw new ApproverError("not_active", `This approver is ${a.status}`);
    return { returned: await setPaused(db, a, reason, p.sponsorPersonId, now, keys) };
  });
}

/** A sponsor resumes a paused approver. Counts as activity, so the inactivity pause does not fire again at once. */
export async function resumeApprover(pool: Pool, p: { sponsorPersonId: string; approverPersonId: string }, now = new Date(), keys: Keys = getKeys()): Promise<void> {
  await withTransaction(pool, async (db) => {
    await assertSponsor(db, p.sponsorPersonId);
    const a = await getApprover(db, p.approverPersonId, { lock: true });
    if (!a) throw new ApproverError("not_approver", "That person is not an approver");
    if (a.status !== "paused") throw new ApproverError("not_active", a.status === "active" ? "This approver is not paused" : "This approver is deactivated");
    await db.query("UPDATE approvers SET status = 'active', pause_reason = NULL, last_active_at = $2, updated_at = $2 WHERE person_id = $1", [a.personId, now]);
    await appendAudit(db, { actorPersonId: p.sponsorPersonId, actorRole: "sponsor", action: "approver.resumed", entityType: "approver", entityId: a.personId, subjectPersonId: a.personId }, keys);
  });
}

/** A sponsor proposes deactivating an approver; a second sponsor approves. */
export async function proposeApproverDeactivation(pool: Pool, p: { sponsorPersonId: string; approverPersonId: string; reason: string }, now = new Date(), keys: Keys = getKeys()): Promise<string> {
  const reason = p.reason?.trim() ?? "";
  if (reason.length < 3 || reason.length > 500) throw new ApproverError("invalid", "Give a reason (3 to 500 characters)");
  return withTransaction(pool, async (db) => {
    const a = await getApprover(db, p.approverPersonId);
    if (!a) throw new ApproverError("not_approver", "That person is not an approver");
    if (a.status === "deactivated") throw new ApproverError("already_deactivated", "This approver is already deactivated");
    return requestAction(db, { kind: "approver.deactivate", initiatedBy: p.sponsorPersonId, subject: a.personId, payload: { personId: a.personId }, reason }, now, keys);
  });
}

/** The second sponsor approves: deactivated for good, signed out, and the open queue goes back to round-robin. */
export const approveApproverDeactivation = (pool: Pool, p: { id: string; approvedBy: string }, now = new Date(), keys: Keys = getKeys()) =>
  approveAndExecute(pool, p, async (db, act: PendingAction) => {
    const personId = String(act.payload.personId);
    const a = await getApprover(db, personId, { lock: true });
    if (!a) throw new ApproverError("not_approver", "That person is not an approver");
    if (a.status === "deactivated") throw new ApproverError("already_deactivated", "This approver is already deactivated");
    await db.query("UPDATE approvers SET status = 'deactivated', pause_reason = NULL, updated_at = $2 WHERE person_id = $1", [personId, now]);
    await db.query("UPDATE users SET status = 'deactivated' WHERE person_id = $1 AND role = 'approver'", [personId]);
    // Signed out only if they hold no other active staff role (a sponsor who also approved keeps that).
    const other = await db.query("SELECT 1 FROM users WHERE person_id = $1 AND role <> 'approver' AND status = 'active'", [personId]);
    if (other.rows.length === 0) await revokeAllSessions(db, personId, now);
    const returned = await returnQueue(db, personId, now);
    await appendAudit(db, { actorPersonId: p.approvedBy, actorRole: "sponsor", action: "approver.deactivated", entityType: "approver", entityId: personId, subjectPersonId: personId, reason: `${act.reason ?? ""} (asked by ${act.initiatedBy}); ${returned.length} open claims back to round-robin` }, keys);
    return { returned };
  }, now, keys);

// ---------- conflicts ----------

export async function addConflict(pool: Pool, p: { sponsorPersonId: string; approverPersonId: string; studentPersonId: string; reason: string }, now = new Date(), keys: Keys = getKeys()): Promise<void> {
  const reason = p.reason?.trim() ?? "";
  if (reason.length < 3 || reason.length > 500) throw new ApproverError("invalid", "Give a reason (3 to 500 characters)");
  await withTransaction(pool, async (db) => {
    await assertSponsor(db, p.sponsorPersonId);
    const a = await getApprover(db, p.approverPersonId, { lock: true });
    if (!a) throw new ApproverError("not_approver", "That person is not an approver");
    if ((await db.query("SELECT 1 FROM students WHERE person_id = $1", [p.studentPersonId])).rows.length === 0) throw new ApproverError("not_found", "Unknown student");
    try {
      await db.query("INSERT INTO approver_conflicts (approver_person_id, student_person_id, reason, added_by, added_at) VALUES ($1,$2,$3,$4,$5)", [a.personId, p.studentPersonId, reason, p.sponsorPersonId, now]);
    } catch (e) {
      if ((e as { code?: string }).code === "23505") throw new ApproverError("conflict_exists", "This conflict is already recorded");
      throw e;
    }
    await returnStudentClaims(db, a.personId, p.studentPersonId, "returned to round-robin: a conflict was recorded", now);
    await appendAudit(db, { actorPersonId: p.sponsorPersonId, actorRole: "sponsor", action: "approver.conflict_added", entityType: "approver", entityId: a.personId, subjectPersonId: p.studentPersonId, reason }, keys);
  });
}

export async function removeConflict(pool: Pool, p: { sponsorPersonId: string; approverPersonId: string; studentPersonId: string }, now = new Date(), keys: Keys = getKeys()): Promise<void> {
  await withTransaction(pool, async (db) => {
    await assertSponsor(db, p.sponsorPersonId);
    const r = await db.query("UPDATE approver_conflicts SET removed_by = $3, removed_at = $4 WHERE approver_person_id = $1 AND student_person_id = $2 AND removed_at IS NULL RETURNING id", [p.approverPersonId, p.studentPersonId, p.sponsorPersonId, now]);
    if (r.rows.length === 0) throw new ApproverError("not_found", "No such conflict");
    await appendAudit(db, { actorPersonId: p.sponsorPersonId, actorRole: "sponsor", action: "approver.conflict_removed", entityType: "approver", entityId: p.approverPersonId, subjectPersonId: p.studentPersonId }, keys);
  });
}

/** For sponsors: the students this approver must never get, with who they are and why (open conflicts only). */
export async function listConflicts(db: Db, approverPersonId: string, keys: Keys = getKeys()): Promise<{ studentPersonId: string; name: string; reason: string; addedAt: Date }[]> {
  const { rows } = await db.query<{ student_person_id: string; reason: string; added_at: Date }>(
    "SELECT student_person_id, reason, added_at FROM approver_conflicts WHERE approver_person_id = $1 AND removed_at IS NULL ORDER BY added_at", [approverPersonId],
  );
  return Promise.all(rows.map(async (r) => ({ studentPersonId: r.student_person_id, name: await displayName(db, r.student_person_id, keys), reason: r.reason, addedAt: r.added_at })));
}

export const hasConflict = async (db: Db, approverPersonId: string, studentPersonId: string): Promise<boolean> =>
  (await db.query("SELECT 1 FROM approver_conflicts WHERE approver_person_id = $1 AND student_person_id = $2 AND removed_at IS NULL", [approverPersonId, studentPersonId])).rows.length > 0;

// ---------- the server's checks ----------

/** The Indian day `now` falls in. */
const istDay = (now: Date) => { const from = startOfIstDay(now); return { from, to: new Date(from.getTime() + DAY_MS) }; };

/** What the approver approved today (India time): the approved amount of each claim they approved, partly approved or passed for a second approval. */
export async function approvedToday(db: Db, personId: string, now: Date): Promise<number> {
  const { from, to } = istDay(now);
  return Number((await db.query<{ total: string }>(
    `SELECT COALESCE(sum(COALESCE(c.amount_approved_paise, c.amount_requested_paise)), 0) AS total FROM claims c
      WHERE c.id IN (SELECT e.claim_id FROM claim_events e WHERE e.actor_person_id = $1 AND e.actor_role = 'approver' AND e.kind = 'status'
                       AND e.to_status = ANY($4) AND e.occurred_at >= $2 AND e.occurred_at < $3)`,
    [personId, from, to, APPROVING_STATUSES],
  )).rows[0]!.total);
}

/**
 * The server's check before an approver approves `amountPaise` (call it in the deciding transaction, after locking the
 * approver): active, in term, within the limit and within what is left of today's cap.
 */
export async function assertMayApprove(db: Db, personId: string, amountPaise: number, now: Date): Promise<Approver> {
  const a = await getApprover(db, personId, { lock: true });
  if (!a) throw new ApproverError("not_approver", "You are not an approver");
  if (a.status !== "active") throw new ApproverError("not_active", a.status === "paused" ? "You are paused: ask a sponsor to resume you" : "You are no longer an approver");
  if (now >= a.termUntil) throw new ApproverError("term_ended", "Your term as an approver has ended: ask a sponsor to renew it");
  if (amountPaise > a.limitPaise) throw new ApproverError("over_limit", `Rs ${rupeesText(amountPaise)} is over your limit of Rs ${rupeesText(a.limitPaise)}`, { limitPaise: a.limitPaise });
  const today = await approvedToday(db, personId, now);
  if (today + amountPaise > a.dailyCapPaise) {
    throw new ApproverError("over_daily_cap", `That would take you past your daily cap of Rs ${rupeesText(a.dailyCapPaise)} (Rs ${rupeesText(Math.max(0, a.dailyCapPaise - today))} left today)`, { leftPaise: Math.max(0, a.dailyCapPaise - today) });
  }
  return a;
}

/** Records activity as an approver (a decision, a bill check...), for the inactivity pause. */
export async function touchApprover(db: Db, personId: string, now: Date): Promise<void> {
  await db.query("UPDATE approvers SET last_active_at = GREATEST(last_active_at, $2) WHERE person_id = $1 AND status <> 'deactivated'", [personId, now]);
}

/**
 * Who may be given a claim (the assignment engine, #48, picks among them): active, in term, limit at least the amount, the
 * amount still fits today's cap, no conflict with the student, and health-cleared for a health claim.
 */
export async function eligibleApprovers(db: Db, c: { amountPaise: number; studentPersonId: string; health: boolean }, now: Date, o: { ignoreCap?: boolean } = {}): Promise<string[]> {
  const { rows } = await db.query<{ person_id: string; daily_cap_paise: string }>(
    `SELECT a.person_id, a.daily_cap_paise FROM approvers a
      WHERE a.status = 'active' AND a.term_until > $1 AND a.limit_paise >= $2 AND (a.health_cleared OR NOT $3)
        AND EXISTS (SELECT 1 FROM users u WHERE u.person_id = a.person_id AND u.role = 'approver' AND u.status = 'active')
        AND NOT EXISTS (SELECT 1 FROM approver_conflicts x WHERE x.approver_person_id = a.person_id AND x.student_person_id = $4 AND x.removed_at IS NULL)
      ORDER BY a.created_at, a.person_id`, [now, c.amountPaise, c.health, c.studentPersonId],
  );
  const out: string[] = [];
  // A post-check (#55) approves no money, so the daily cap does not apply to it.
  for (const r of rows) if (o.ignoreCap || (await approvedToday(db, r.person_id, now)) + c.amountPaise <= Number(r.daily_cap_paise)) out.push(r.person_id);
  return out;
}

// ---------- inactivity ----------

export interface InactivityReport { paused: string[] }

/**
 * Daily: an active approver with no activity (no decision, no sign-in) for 14 days and nothing in their queue is paused,
 * and the sponsors are told.
 */
export async function pauseInactiveApprovers(pool: Pool, now = new Date(), keys: Keys = getKeys()): Promise<InactivityReport> {
  const since = new Date(now.getTime() - INACTIVE_DAYS * DAY_MS);
  return withTransaction(pool, async (db) => {
    const { rows } = await db.query<Row>(
      `SELECT a.* FROM approvers a LEFT JOIN staff_credentials s ON s.person_id = a.person_id
        WHERE a.status = 'active' AND GREATEST(a.last_active_at, COALESCE(s.last_login_at, a.last_active_at)) < $1
          AND NOT EXISTS (SELECT 1 FROM claims c WHERE c.assigned_approver_id = a.person_id AND c.status = ANY($2))
        FOR UPDATE OF a`, [since, OPEN_QUEUE],
    );
    const paused: string[] = [];
    for (const r of rows) {
      const a = toApprover(r);
      await setPaused(db, a, `no activity for ${INACTIVE_DAYS} days`, null, now, keys);
      const name = (await getFields(db, a.personId, ["name"], keys).catch(() => ({ name: null }))).name ?? "An approver";
      await notifyRole(db, "sponsor", { template: "approver.paused_inactive", vars: { name, days: String(INACTIVE_DAYS) }, dedupeKey: `approver.paused_inactive:${a.personId}:${now.toISOString().slice(0, 10)}` }, now);
      paused.push(a.personId);
    }
    return { paused };
  });
}

