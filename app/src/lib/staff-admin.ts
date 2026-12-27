import type { Pool } from "pg";
import type { Db } from "./db-types";
import { appendAudit, verifyChain } from "./audit";
import type { ChainResult } from "./audit";
import { getKeys } from "./crypto";
import type { Keys } from "./crypto";
import { getDelivery } from "./delivery";
import type { Delivery } from "./delivery";
import { parseEnv } from "./env";
import { isEmail, normalizeEmail } from "./identity";
import { rupeesText } from "./money";
import { getFields } from "./personal-data";
import { CREATABLE_ROLES, ONE_OWNER_ROLES, isOneOwnerRole } from "./permissions";
import type { CreatableRole, OneOwnerRole, Role } from "./permissions";
import { revokeAllSessions } from "./sessions";
import { issueInvite, prepareStaffPerson, AuthError } from "./staff-auth";
import { SETTINGS, approveRuleChange, currentRuleSet, scopeOf } from "./settings";
import type { SettingKey } from "./settings";
import { KINDS, TwoPersonError, approveAndExecute, assertMayInitiate, pendingFor, requestAction } from "./two-person";
import type { Kind } from "./two-person";
import { withTransaction } from "./tx";

/**
 * Owner functions (issue #29): create and deactivate sponsors, admins and volunteers (always two owners; one owner
 * alone for a reviewer: ONE_OWNER_ROLES), the global
 * settings, and reading the audit log. Admin functions for students are in students-admin.ts.
 */
export class StaffAdminError extends Error {
  constructor(public code: "invalid" | "unknown_person" | "not_staff" | "self" | "last_sponsors" | "already_inactive", message: string) {
    super(message);
    this.name = "StaffAdminError";
  }
}

const CREATABLE: readonly Role[] = CREATABLE_ROLES;
/** The two-person kind that invites each role that needs a second owner ("staff.create_sponsor", ...). */
const createKind = (role: Exclude<CreatableRole, OneOwnerRole>): Kind => `staff.create_${role}`;

/** The checks every new team member passes, alone or with a second owner. Returns the email, normalized. */
function checkNewStaff(p: { name: string; email: string; role: string }): string {
  if (!CREATABLE.includes(p.role as Role)) throw new StaffAdminError("invalid", `Owners create ${CREATABLE.join(", ")}`);
  const email = normalizeEmail(p.email);
  if (!p.name.trim() || p.name.length > 120) throw new StaffAdminError("invalid", "Enter the person's name");
  if (!isEmail(email)) throw new StaffAdminError("invalid", "Enter a valid email address");
  return email;
}

/** Stores the person (encrypted) and refuses someone who already holds the role. */
async function preparePerson(db: Db, p: { name: string; role: string }, email: string, keys: Keys): Promise<string> {
  const personId = await prepareStaffPerson(db, { name: p.name.trim(), email }, keys);
  if ((await db.query("SELECT 1 FROM users WHERE person_id = $1 AND role = $2 AND status = 'active'", [personId, p.role])).rows.length > 0) {
    throw new AuthError("account_exists", `This person is already an active ${p.role}`);
  }
  return personId;
}

/** Throws unless the person is an active owner (who may add or remove a reviewer alone). */
async function assertOwner(db: Db, personId: string): Promise<void> {
  if ((await db.query("SELECT 1 FROM users WHERE person_id = $1 AND role = 'owner' AND status = 'active'", [personId])).rows.length === 0) {
    throw new TwoPersonError("not_authorized_to_initiate", "Only an owner may do this");
  }
}

export interface InviteSent { link: string; expiresAt: Date; emailed: boolean }

/** The invite's link, emailed to the person when email is set up; the owner still has it on screen otherwise. */
async function sendInvite(pool: Pool, inv: { personId: string; token: string; expiresAt: Date }, deps: { delivery?: Delivery }, keys: Keys): Promise<InviteSent> {
  const link = `${parseEnv().PUBLIC_BASE_URL}/staff/accept?token=${inv.token}`;
  let emailed = false;
  try {
    const email = (await getFields(pool, inv.personId, ["email"], keys)).email;
    if (email) {
      await (deps.delivery ?? getDelivery()).send({ channel: "email", to: email, subject: "You are invited to SSDF", body: `You have been invited to help run SSDF. Set up your account here (the link works once and expires in 3 days): ${link}` });
      emailed = true;
    }
  } catch { /* the owner still has the link on screen */ }
  return { link, expiresAt: inv.expiresAt, emailed };
}

export interface StaffMember { personId: string; name: string | null; email: string | null; roles: { role: Role; status: string }[]; lastLoginAt: Date | null; setUp: boolean }

/** Everyone who holds, or has been invited to, a staff role. Owners may see staff names and emails. */
export async function listStaff(db: Db, keys: Keys = getKeys()): Promise<StaffMember[]> {
  const { rows } = await db.query<{ person_id: string; roles: { role: Role; status: string }[]; last_login_at: Date | null }>(
    `SELECT u.person_id, json_agg(json_build_object('role', u.role, 'status', u.status) ORDER BY u.role) AS roles, max(c.last_login_at) AS last_login_at
       FROM users u LEFT JOIN staff_credentials c ON c.person_id = u.person_id WHERE u.role <> 'student' GROUP BY u.person_id ORDER BY max(u.created_at)`);
  const out: StaffMember[] = [];
  for (const r of rows) {
    const f = await getFields(db, r.person_id, ["name", "email"], keys).catch(() => ({ name: null, email: null }));
    out.push({ personId: r.person_id, name: f.name, email: f.email, roles: r.roles, lastLoginAt: r.last_login_at, setUp: true });
  }
  // people invited who have not finished setting up yet
  const waiting = await db.query<{ person_id: string; roles: Role[] }>(
    `SELECT i.person_id, i.roles::text[] AS roles FROM staff_invites i
      WHERE i.accepted_at IS NULL AND i.expires_at > now() AND NOT EXISTS (SELECT 1 FROM users u WHERE u.person_id = i.person_id AND u.role <> 'student')`);
  for (const w of waiting.rows) {
    const f = await getFields(db, w.person_id, ["name", "email"], keys).catch(() => ({ name: null, email: null }));
    out.push({ personId: w.person_id, name: f.name, email: f.email, roles: w.roles.map((role) => ({ role, status: "invited" })), lastLoginAt: null, setUp: false });
  }
  return out;
}

/** An owner proposes a new sponsor or admin. The person and their details are stored now (encrypted); a second owner must approve before any invite exists. */
export async function proposeStaff(
  pool: Pool, p: { proposedBy: string; name: string; email: string; role: string }, now = new Date(), keys: Keys = getKeys(),
): Promise<string> {
  const email = checkNewStaff(p);
  if (isOneOwnerRole(p.role)) throw new StaffAdminError("invalid", `One owner invites a ${p.role} alone: no second owner is needed`);
  const kind = createKind(p.role as Exclude<CreatableRole, OneOwnerRole>);
  await assertMayInitiate(pool, kind, p.proposedBy);
  return withTransaction(pool, async (db) => {
    const personId = await preparePerson(db, p, email, keys);
    return requestAction(db, { kind, initiatedBy: p.proposedBy, subject: personId, payload: { personId, role: p.role } }, now, keys);
  });
}

/** An owner invites a reviewer alone (ONE_OWNER_ROLES): the invite exists at once, and the audit log records who sent it. */
export async function inviteStaffAlone(
  pool: Pool, p: { invitedBy: string; name: string; email: string; role: string }, deps: { delivery?: Delivery } = {}, now = new Date(), keys: Keys = getKeys(),
): Promise<InviteSent> {
  const email = checkNewStaff(p);
  if (!isOneOwnerRole(p.role)) throw new StaffAdminError("invalid", `A ${p.role} needs a second owner to approve: only ${ONE_OWNER_ROLES.join(", ")} can be invited alone`);
  const inv = await withTransaction(pool, async (db) => {
    await assertOwner(db, p.invitedBy);
    const personId = await preparePerson(db, p, email, keys);
    const issued = await issueInvite(db, { personId, roles: [p.role as Role], invitedBy: p.invitedBy }, {}, now, keys);
    await appendAudit(db, { actorPersonId: p.invitedBy, actorRole: "owner", action: "staff.invited_alone", entityType: "staff", entityId: personId, reason: p.role }, keys);
    return { personId, ...issued };
  });
  return sendInvite(pool, inv, deps, keys);
}

/** The second owner approves; the invite is issued. The link is shown to the approver and emailed to the person when email is set up. */
export async function approveStaff(
  pool: Pool, p: { id: string; approvedBy: string }, deps: { delivery?: Delivery } = {}, now = new Date(), keys: Keys = getKeys(),
): Promise<InviteSent> {
  const out = await approveAndExecute(pool, p, async (db, action) => {
    const { personId, role } = action.payload as { personId: string; role: Role };
    const inv = await issueInvite(db, { personId, roles: [role], invitedBy: action.initiatedBy }, {}, now, keys);
    return { personId, ...inv };
  }, now, keys);
  return sendInvite(pool, out, deps, keys);
}

/** An owner proposes deactivating a sponsor or admin. A second owner must approve. */
export async function proposeDeactivation(
  pool: Pool, p: { proposedBy: string; personId: string; role: string }, now = new Date(), keys: Keys = getKeys(),
): Promise<string> {
  await assertMayInitiate(pool, "staff.deactivate", p.proposedBy);
  checkDeactivation(p);
  if (isOneOwnerRole(p.role)) throw new StaffAdminError("invalid", `One owner removes a ${p.role} alone: no second owner is needed`);
  return withTransaction(pool, async (db) => {
    await assertActiveRole(db, p);
    return requestAction(db, { kind: "staff.deactivate", initiatedBy: p.proposedBy, subject: p.personId, payload: { personId: p.personId, role: p.role } }, now, keys);
  });
}

/** An owner removes a reviewer alone (ONE_OWNER_ROLES); they are signed out at once. */
export async function deactivateAlone(pool: Pool, p: { deactivatedBy: string; personId: string; role: string }, now = new Date(), keys: Keys = getKeys()): Promise<void> {
  checkDeactivation({ proposedBy: p.deactivatedBy, ...p });
  if (!isOneOwnerRole(p.role)) throw new StaffAdminError("invalid", `Removing a ${p.role} needs a second owner to approve`);
  await withTransaction(pool, async (db) => {
    await assertOwner(db, p.deactivatedBy);
    await assertActiveRole(db, p);
    await deactivateRole(db, { personId: p.personId, role: p.role as Role, by: p.deactivatedBy, reason: `${p.role}; alone` }, now, keys);
  });
}

function checkDeactivation(p: { proposedBy: string; personId: string; role: string }): void {
  if (!CREATABLE.includes(p.role as Role)) throw new StaffAdminError("invalid", `Only ${CREATABLE.join(", ")} can be deactivated here`);
  if (p.personId === p.proposedBy) throw new StaffAdminError("self", "You cannot deactivate yourself");
}

async function assertActiveRole(db: Db, p: { personId: string; role: string }): Promise<void> {
  const row = (await db.query<{ status: string }>("SELECT status FROM users WHERE person_id = $1 AND role = $2", [p.personId, p.role])).rows[0];
  if (!row) throw new StaffAdminError("not_staff", `That person is not a ${p.role}`);
  if (row.status !== "active") throw new StaffAdminError("already_inactive", `That ${p.role} is already ${row.status}`);
}

/** Takes the role away and signs the person out everywhere. */
async function deactivateRole(db: Db, p: { personId: string; role: Role; by: string; reason: string }, now: Date, keys: Keys): Promise<void> {
  const r = await db.query("UPDATE users SET status = 'deactivated' WHERE person_id = $1 AND role = $2 AND status = 'active' RETURNING id", [p.personId, p.role]);
  if (r.rows.length === 0) throw new StaffAdminError("already_inactive", "Already deactivated");
  await revokeAllSessions(db, p.personId, now);
  await appendAudit(db, { actorPersonId: p.by, actorRole: "owner", action: "staff.deactivated", entityType: "staff", entityId: p.personId, reason: p.reason }, keys);
}

/**
 * Applies a deactivation. The two-person rule needs two sponsors to exist, so the last two cannot be removed.
 * The person is signed out everywhere.
 */
export async function approveDeactivation(pool: Pool, p: { id: string; approvedBy: string }, now = new Date(), keys: Keys = getKeys()): Promise<void> {
  await approveAndExecute(pool, p, async (db, action) => {
    const { personId, role } = action.payload as { personId: string; role: Role };
    if (role === "sponsor") {
      const left = (await db.query<{ n: number }>("SELECT count(DISTINCT person_id)::int AS n FROM users WHERE role = 'sponsor' AND status = 'active' AND person_id <> $1", [personId])).rows[0]!.n;
      if (left < 2) throw new StaffAdminError("last_sponsors", "At least two sponsors must stay active, or payments cannot be confirmed");
    }
    await deactivateRole(db, { personId, role, by: p.approvedBy, reason: `${role}; proposed by ${action.initiatedBy}` }, now, keys);
  }, now, keys);
}

// ---------- waiting approvals ----------
export interface PendingItem { id: string; kind: Kind; description: string; detail: string; initiatedBy: string; initiatedAt: Date; reason: string | null }

/** Requests waiting for this person (never their own), described in plain words. */
export async function listPendingApprovals(db: Db, personId: string, now = new Date(), keys: Keys = getKeys()): Promise<PendingItem[]> {
  const items = await pendingFor(db, personId, now);
  const out: PendingItem[] = [];
  for (const a of items) {
    const payload = a.payload as { personId?: string; role?: string; changes?: Record<string, unknown> };
    let detail = "";
    if (payload.personId && a.kind.startsWith("approver.")) {
      const f = await getFields(db, payload.personId, ["name", "email"], keys).catch(() => ({ name: null, email: null }));
      const c = (payload.changes ?? {}) as { limitPaise?: number; dailyCapPaise?: number; healthCleared?: boolean; renewTerm?: boolean };
      const what = [
        c.limitPaise !== undefined && `limit to Rs ${rupeesText(c.limitPaise)}`, c.dailyCapPaise !== undefined && `daily cap to Rs ${rupeesText(c.dailyCapPaise)}`,
        c.healthCleared !== undefined && (c.healthCleared ? "health-cleared" : "no longer health-cleared"), c.renewTerm && "term renewed for a year",
      ].filter(Boolean).join(", ");
      detail = `approver ${f.name ?? "?"} (${f.email ?? "no email"})${what ? `: ${what}` : ""}`;
    } else if (payload.personId && (a.kind.startsWith("staff.") || a.kind === "student.edit_name")) {
      const f = await getFields(db, payload.personId, ["name", "email", "pending_name", "student_id"], keys).catch(() => ({ name: null, email: null, pending_name: null, student_id: null }));
      if (a.kind === "student.edit_name") detail = `student ${f.student_id ?? "?"}: "${f.name ?? "?"}" to "${f.pending_name ?? "?"}"`;
      else detail = `${payload.role ?? ""}: ${f.name ?? "?"} (${f.email ?? "no email"})`;
    } else if (a.kind === "category.change") {
      const { describeCategoryChange } = await import("./categories");
      detail = await describeCategoryChange(db, a.payload as unknown as Parameters<typeof describeCategoryChange>[1]);
    } else if (payload.changes) {
      const now_ = (await currentRuleSet(db)).values;
      detail = Object.entries(payload.changes).map(([k, v]) => `${SETTINGS[k as SettingKey]?.description ?? k}: ${now_[k as SettingKey] ?? "?"} to ${v}`).join("; ");
    }
    out.push({ id: a.id, kind: a.kind, description: KINDS[a.kind].description, detail, initiatedBy: a.initiatedBy, initiatedAt: a.initiatedAt, reason: a.reason });
  }
  return out;
}

export interface ApproveResult { kind: Kind; link?: string; expiresAt?: Date; emailed?: boolean; version?: number }

/** One entry point for approving whatever is waiting, by kind. The two-person rule is enforced underneath. */
export async function approvePending(pool: Pool, p: { id: string; approvedBy: string }, deps: { delivery?: Delivery } = {}, now = new Date(), keys: Keys = getKeys()): Promise<ApproveResult> {
  const row = (await pool.query<{ kind: Kind }>("SELECT kind FROM two_person_actions WHERE id = $1", [p.id])).rows[0];
  if (!row) throw new TwoPersonError("unknown_action", "Unknown request");
  switch (row.kind) {
    case "staff.create_sponsor":
    case "staff.create_volunteer":
    case "staff.create_admin": return { kind: row.kind, ...(await approveStaff(pool, p, deps, now, keys)) };
    case "staff.deactivate": await approveDeactivation(pool, p, now, keys); return { kind: row.kind };
    case "approver.create": {
      const { approveApproverCreation } = await import("./approvers");
      return { kind: row.kind, ...(await approveApproverCreation(pool, p, deps, now, keys)) };
    }
    case "approver.raise_limit": {
      const { approveApproverChange } = await import("./approvers");
      await approveApproverChange(pool, p, now, keys);
      return { kind: row.kind };
    }
    case "approver.deactivate": {
      const { approveApproverDeactivation } = await import("./approvers");
      await approveApproverDeactivation(pool, p, now, keys);
      return { kind: row.kind };
    }
    case "settings.global":
    case "rules.change": return { kind: row.kind, ...(await approveRuleChange(pool, p, now, keys)) };
    case "category.change": {
      const { approveCategoryChange } = await import("./categories");
      await approveCategoryChange(pool, p, now, keys);
      return { kind: row.kind };
    }
    case "student.edit_name": {
      const { approveNameChange } = await import("./students-admin");
      await approveNameChange(pool, p, now, keys);
      return { kind: row.kind };
    }
    case "payments.resume": {
      const { approveResume } = await import("./payment-safety");
      await approveResume(pool, p, now, keys);
      return { kind: row.kind };
    }
    case "refund": {
      const { approveRefund } = await import("./refunds");
      await approveRefund(pool, p, now, keys);
      return { kind: row.kind };
    }
    case "writeoff": {
      const { approveWriteOff } = await import("./recovery");
      await approveWriteOff(pool, p, now, keys);
      return { kind: row.kind };
    }
    case "reconciliation.signoff": {
      const { approveReconciliationSignoff } = await import("./statements");
      await approveReconciliationSignoff(pool, p, now, keys);
      return { kind: row.kind };
    }
    default: throw new TwoPersonError("unknown_kind", `Nothing is wired to carry out ${row.kind} yet`);
  }
}

// ---------- audit log ----------
export interface AuditRow { seq: number; at: Date; actor: string | null; actorName: string | null; actorRole: string | null; action: string; entityType: string; entityId: string; reason: string | null; fieldNames: string[] }
export interface AuditFilter { action?: string; entityId?: string; subjectPersonId?: string; before?: number; limit?: number; from?: Date; to?: Date }

/**
 * Reads the audit log. Owners and sponsors see everything; approvers and admins see only their own actions
 * (plan section 1). Values are never shown: the log holds them encrypted.
 */
export async function listAudit(db: Db, viewer: { personId: string; roles: Role[] }, f: AuditFilter = {}, keys: Keys = getKeys()): Promise<{ rows: AuditRow[]; scope: "all" | "own"; next: number | null }> {
  const all = viewer.roles.includes("owner") || viewer.roles.includes("sponsor");
  const where: string[] = []; const args: unknown[] = [];
  const add = (sql: string, v: unknown) => { args.push(v); where.push(sql.replace("?", `$${args.length}`)); };
  if (!all) add("actor_person_id = ?", viewer.personId);
  if (f.action) add("action LIKE ?", `${f.action.replace(/[%_]/g, "")}%`);
  if (f.entityId) add("entity_id = ?", f.entityId);
  // A person: what was done about them, and what they did.
  if (f.subjectPersonId) { args.push(f.subjectPersonId); where.push(`(subject_person_id = $${args.length} OR actor_person_id = $${args.length})`); }
  if (f.before) add("seq < ?", f.before);
  if (f.from) add("occurred_at >= ?", f.from);
  if (f.to) add("occurred_at < ?", f.to);
  const limit = Math.min(Math.max(f.limit ?? 50, 1), 200);
  const { rows } = await db.query<{ seq: string; occurred_at: Date; actor_person_id: string | null; actor_role: string | null; action: string; entity_type: string; entity_id: string; reason: string | null; field_names: string[] }>(
    `SELECT seq, occurred_at, actor_person_id, actor_role, action, entity_type, entity_id, reason, field_names FROM audit_events ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY seq DESC LIMIT ${limit + 1}`, args);
  const page = rows.slice(0, limit);
  const names = new Map<string, string | null>();
  for (const r of page) {
    if (r.actor_person_id && !names.has(r.actor_person_id) && all) names.set(r.actor_person_id, (await getFields(db, r.actor_person_id, ["name"], keys).catch(() => ({ name: null }))).name);
  }
  return {
    scope: all ? "all" : "own",
    next: rows.length > limit ? Number(page[page.length - 1]!.seq) : null,
    rows: page.map((r) => ({ seq: Number(r.seq), at: r.occurred_at, actor: r.actor_person_id, actorName: r.actor_person_id ? (names.get(r.actor_person_id) ?? null) : null, actorRole: r.actor_role, action: r.action, entityType: r.entity_type, entityId: r.entity_id, reason: r.reason, fieldNames: r.field_names })),
  };
}

export const verifyAuditChain = (db: Db): Promise<ChainResult> => verifyChain(db);

export { scopeOf };
