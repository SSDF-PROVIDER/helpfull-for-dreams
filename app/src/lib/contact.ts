import type { Pool } from "pg";
import type { Db } from "./db-types";
import { appendAudit } from "./audit";
import { getKeys } from "./crypto";
import type { Keys } from "./crypto";
import { getDelivery } from "./delivery";
import { parseEnv } from "./env";
import { isEmail, nameKey, normalizeEmail, normalizeMobile } from "./identity";
import { StudentAuthError, auditCtx, checkOtp, issueOtp, notify } from "./otp";
import type { Ctx, Deps } from "./otp";
import { findPersonByLookup, getField, getFields, setField } from "./personal-data";
import { allowRate, ipSubject } from "./rate-limit";
import { hashToken, newToken, revokeAllSessions } from "./sessions";
import { HOUR_MS } from "./time";
import { withTransaction } from "./tx";

/**
 * Contact changes and lost-access recovery (issue #22). Both take 48 hours to apply, tell the OLD
 * mobile and email at the start ("Not you? Report"), and can be cancelled by a report. The database
 * itself refuses any other change to a person's verified mobile or email (migration 0008).
 */
export const COOLING_OFF_MS = 48 * HOUR_MS;
/** Where an account recovery keeps the new email until it is applied. */
const RECOVERY_FIELD = "recovery_email";

const defaultDeps = (): Deps => ({ delivery: getDelivery(), baseUrl: parseEnv().PUBLIC_BASE_URL });
const reportLink = (d: Deps, token: string) => `${d.baseUrl ?? parseEnv().PUBLIC_BASE_URL}/report/${token}`;

/** Lets the cooling-off code (and erasure) write protected contact fields, for this transaction only. */
const allowContactWrite = (db: Db) => db.query("SELECT set_config('app.allow_contact_write', 'on', true)");

const alertOld = async (db: Db, d: Deps, keys: Keys, personId: string, field: string, token: string) => {
  const old = await getFields(db, personId, ["mobile", "email"], keys);
  await notify(d, old, "contact.change_requested", { field, link: reportLink(d, token) });
};

/** True while a contact change is waiting (payments to a new bank account use the same rule, Phase 4). */
export async function hasPendingContactChange(db: Db, personId: string): Promise<boolean> {
  const r = await db.query("SELECT 1 FROM contact_change_requests WHERE person_id = $1 AND status IN ('otp_pending','cooling_off') UNION ALL SELECT 1 FROM account_recoveries WHERE person_id = $1 AND status IN ('pending_admin','cooling_off')", [personId]);
  return r.rows.length > 0;
}

export type ChangeStart = { status: "otp_sent" } | { status: "open_request" } | { status: "same_value" } | { status: "rate_limited" };

/**
 * Student asks to change their mobile or email. A code proves it: a new email gets the code itself (it proves the address is
 * theirs); a new mobile cannot be proven without SMS (decisions register 8c), so its code goes to the student's current email,
 * which proves the account's owner asked. Where SMS is in use (development) the new mobile gets it too.
 */
export async function requestContactChange(
  pool: Pool, p: { personId: string; field: "mobile" | "email"; newValue: string }, ctx: Ctx = {}, now = new Date(), deps: Deps = defaultDeps(), keys: Keys = getKeys(),
): Promise<ChangeStart> {
  const value = p.field === "mobile" ? normalizeMobile(p.newValue) : (isEmail(normalizeEmail(p.newValue)) ? normalizeEmail(p.newValue) : null);
  if (!value) throw new StudentAuthError("invalid_input", `That ${p.field} is not valid`, [p.field]);
  if (!(await allowRate(pool, "otpPerPerson", p.personId, now))) return { status: "rate_limited" };
  return withTransaction(pool, async (db): Promise<ChangeStart> => {
    if ((await getField(db, p.personId, p.field, keys)) === value) return { status: "same_value" };
    const open = await db.query("SELECT 1 FROM contact_change_requests WHERE person_id = $1 AND field = $2 AND status IN ('otp_pending','cooling_off')", [p.personId, p.field]);
    if (open.rows.length > 0) return { status: "open_request" };
    await setField(db, p.personId, `pending_${p.field}`, value, {}, keys);
    // The real report token is created when the wait starts (below); until then this is a placeholder nobody holds.
    const req = await db.query<{ id: string }>(
      "INSERT INTO contact_change_requests (person_id, field, status, report_token_hash, created_at) VALUES ($1,$2,'otp_pending',$3,$4) RETURNING id",
      [p.personId, p.field, hashToken(newToken()), now],
    );
    const codeEmail = p.field === "email" ? value : await getField(db, p.personId, "email", keys);
    await issueOtp(db, deps, keys, p.personId, "contact", p.field === "mobile" ? value : null, codeEmail, now);
    await appendAudit(db, { actorPersonId: p.personId, actorRole: "student", action: "contact.change_requested", entityType: "contact_change", entityId: req.rows[0]!.id, reason: p.field, ...auditCtx(ctx) }, keys);
    return { status: "otp_sent" };
  });
}
/** The right code starts the 48 hour wait and alerts the old mobile and email. Nothing changes yet. */
export async function verifyContactChange(
  pool: Pool, p: { personId: string; code: string }, ctx: Ctx = {}, now = new Date(), deps: Deps = defaultDeps(), keys: Keys = getKeys(),
): Promise<{ ok: true; applyAfter: Date } | { ok: false }> {
  return withTransaction(pool, async (db) => {
    const r = (await db.query<{ id: string; field: string }>(
      "SELECT id, field FROM contact_change_requests WHERE person_id = $1 AND status = 'otp_pending' ORDER BY created_at DESC LIMIT 1 FOR UPDATE", [p.personId],
    )).rows[0];
    if (!r || !(await checkOtp(db, keys, p.personId, "contact", p.code, now))) return { ok: false as const };
    const applyAfter = new Date(now.getTime() + COOLING_OFF_MS);
    // a fresh token for this stage, so the link in the alert is the only copy
    const token = newToken();
    await db.query("UPDATE contact_change_requests SET status = 'cooling_off', verified_at = $2, apply_after = $3, report_token_hash = $4 WHERE id = $1", [r.id, now, applyAfter, hashToken(token)]);
    await alertOld(db, deps, keys, p.personId, r.field, token);
    await appendAudit(db, { actorPersonId: p.personId, actorRole: "student", action: "contact.cooling_off_started", entityType: "contact_change", entityId: r.id, reason: r.field, ...auditCtx(ctx) }, keys);
    return { ok: true as const, applyAfter };
  });
}

/** Applies changes whose 48 hours are over. Run frequently (the scheduled-jobs issue wires it in). */
export async function applyDueContactChanges(pool: Pool, now = new Date(), deps: Deps = defaultDeps(), keys: Keys = getKeys()): Promise<number> {
  const due = await pool.query<{ id: string }>("SELECT id FROM contact_change_requests WHERE status = 'cooling_off' AND apply_after <= $1 AND field <> 'bank'" /* bank changes: bank.ts */, [now]);
  let applied = 0;
  for (const { id } of due.rows) {
    await withTransaction(pool, async (db) => {
      const r = (await db.query<{ person_id: string; field: "mobile" | "email" }>(
        "SELECT person_id, field FROM contact_change_requests WHERE id = $1 AND status = 'cooling_off' AND apply_after <= $2 FOR UPDATE", [id, now],
      )).rows[0];
      if (!r) return; // reported or already applied in the meantime
      const next = await getField(db, r.person_id, `pending_${r.field}`, keys);
      if (!next) return;
      const before = await getField(db, r.person_id, r.field, keys);
      const old = await getFields(db, r.person_id, ["mobile", "email"], keys);
      await allowContactWrite(db);
      await setField(db, r.person_id, r.field, next, { lookup: true }, keys);
      await db.query("DELETE FROM personal_data WHERE person_id = $1 AND field = $2", [r.person_id, `pending_${r.field}`]);
      await db.query("UPDATE contact_change_requests SET status = 'applied', applied_at = $2 WHERE id = $1", [id, now]);
      await revokeAllSessions(db, r.person_id, now);
      await appendAudit(db, { actorPersonId: null, action: "contact.changed", entityType: "contact_change", entityId: id, subjectPersonId: r.person_id, changes: { [r.field]: { before, after: next } }, reason: "48 hour cooling-off finished" }, keys);
      await notify(deps, old, "contact.changed", { field: r.field });
      applied++;
    });
  }
  return applied;
}

/**
 * "Not you? Report." Anyone holding the link from the alert can cancel a waiting change or recovery.
 * The account is signed out everywhere and must set a new password before signing in again.
 */
export async function reportChange(pool: Pool, p: { token: string }, ctx: Ctx = {}, now = new Date(), keys: Keys = getKeys()): Promise<{ ok: boolean }> {
  const h = hashToken(p.token);
  return withTransaction(pool, async (db) => {
    const c = (await db.query<{ id: string; person_id: string; status: string; field: string }>("SELECT id, person_id, status, field FROM contact_change_requests WHERE report_token_hash = $1 FOR UPDATE", [h])).rows[0];
    const a = c ? undefined : (await db.query<{ id: string; person_id: string; status: string }>("SELECT id, person_id, status FROM account_recoveries WHERE report_token_hash = $1 FOR UPDATE", [h])).rows[0];
    const hit = c ?? a;
    if (!hit) return { ok: false };
    if (c && (c.status === "otp_pending" || c.status === "cooling_off")) {
      await db.query("UPDATE contact_change_requests SET status = 'cancelled', cancelled_at = $2, cancel_reason = 'reported' WHERE id = $1", [c.id, now]);
      await db.query("DELETE FROM personal_data WHERE person_id = $1 AND field = $2", [c.person_id, `pending_${c.field}`]);
      // A reported bank change throws the new bank details away (#60).
      if (c.field === "bank") await db.query("UPDATE bank_account_versions SET status = 'cancelled' WHERE change_request_id = $1 AND status IN ('otp_pending', 'pending_check', 'review')", [c.id]);
    }
    if (a && (a.status === "pending_admin" || a.status === "cooling_off")) {
      await db.query("UPDATE account_recoveries SET status = 'cancelled', cancelled_at = $2 WHERE id = $1", [a.id, now]);
      await db.query("DELETE FROM personal_data WHERE person_id = $1 AND field = $2", [a.person_id, RECOVERY_FIELD]);
    }
    await db.query("UPDATE student_credentials SET must_reset = true WHERE person_id = $1", [hit.person_id]);
    await revokeAllSessions(db, hit.person_id, now);
    await appendAudit(db, { action: "contact.change_reported", entityType: c ? "contact_change" : "account_recovery", entityId: hit.id, reason: `was ${hit.status}`, ...auditCtx(ctx) }, keys);
    return { ok: true };
  });
}

// ---------- Lost access: recovery through an admin identity check ----------

/**
 * A student who cannot receive codes (lost access to their email) asks for recovery with their ID, name and a new email:
 * codes go by email only (decisions register 8c), so the new email is what lets them reset their password.
 * Always answers the same, so it cannot be used to find out who is a student. Nothing happens until
 * an admin has checked the student's identity in person.
 */
export async function requestRecovery(
  pool: Pool, p: { studentId: string; name: string; newEmail: string }, ctx: Ctx = {}, now = new Date(), keys: Keys = getKeys(),
): Promise<void> {
  const email = normalizeEmail(p.newEmail);
  if (!isEmail(email)) throw new StudentAuthError("invalid_input", "That email is not valid", ["email"]);
  if (!(await allowRate(pool, "recoveryPerIp", ipSubject(ctx), now))) return;
  const personId = await findPersonByLookup(pool, "student_id", p.studentId, keys);
  if (!personId) return;
  const enrolled = await pool.query("SELECT 1 FROM students s JOIN student_credentials c USING (person_id) WHERE s.person_id = $1", [personId]);
  if (enrolled.rows.length === 0) return;
  const name = (await getField(pool, personId, "name", keys)) ?? (await getField(pool, personId, "applicant_name", keys)) ?? "";
  if (nameKey(name) !== nameKey(p.name)) return;
  await withTransaction(pool, async (db) => {
    if ((await db.query("SELECT 1 FROM account_recoveries WHERE person_id = $1 AND status IN ('pending_admin','cooling_off')", [personId])).rows.length > 0) return;
    await setField(db, personId, RECOVERY_FIELD, email, {}, keys);
    const r = await db.query<{ id: string }>("INSERT INTO account_recoveries (person_id, status, created_at) VALUES ($1,'pending_admin',$2) RETURNING id", [personId, now]);
    await appendAudit(db, { action: "recovery.requested", entityType: "account_recovery", entityId: r.rows[0]!.id, ...auditCtx(ctx) }, keys);
  });
}

export interface RecoveryItem { id: string; requestedAt: Date; studentId: string | null; name: string | null; passingYear: number | null }

/** Admin queue. Shows who is asking, never any contact detail (an admin cannot see or edit them). */
export async function recoveryQueue(pool: Pool, keys: Keys = getKeys()): Promise<RecoveryItem[]> {
  const { rows } = await pool.query<{ id: string; person_id: string; created_at: Date; passing_year: number | null }>(
    "SELECT a.id, a.person_id, a.created_at, s.passing_year FROM account_recoveries a LEFT JOIN students s USING (person_id) WHERE a.status = 'pending_admin' ORDER BY a.created_at",
  );
  const out: RecoveryItem[] = [];
  for (const r of rows) {
    out.push({ id: r.id, requestedAt: r.created_at, passingYear: r.passing_year, studentId: await getField(pool, r.person_id, "student_id", keys), name: (await getField(pool, r.person_id, "name", keys)) ?? (await getField(pool, r.person_id, "applicant_name", keys)) });
  }
  return out;
}

export class RecoveryError extends Error {
  constructor(public code: "identity_not_checked" | "unknown_request" | "not_pending" | "reason_required", message: string) { super(message); this.name = "RecoveryError"; }
}

/** The admin has checked the student's identity in person. Approving starts the 48 hour wait and alerts the old contacts. */
export async function reviewRecovery(
  pool: Pool, p: { id: string; adminId: string; decision: "approve" | "reject"; identityChecked?: boolean; reason?: string }, ctx: Ctx = {}, now = new Date(), deps: Deps = defaultDeps(), keys: Keys = getKeys(),
): Promise<void> {
  if (p.decision === "approve" && p.identityChecked !== true) throw new RecoveryError("identity_not_checked", "Confirm that you checked the student's identity in person");
  if (p.decision === "reject" && !p.reason?.trim()) throw new RecoveryError("reason_required", "Say why it was rejected");
  await withTransaction(pool, async (db) => {
    const r = (await db.query<{ person_id: string; status: string }>("SELECT person_id, status FROM account_recoveries WHERE id = $1 FOR UPDATE", [p.id])).rows[0];
    if (!r) throw new RecoveryError("unknown_request", "Unknown request");
    if (r.status !== "pending_admin") throw new RecoveryError("not_pending", "This request is not waiting for review");
    if (p.decision === "reject") {
      await db.query("UPDATE account_recoveries SET status = 'rejected', reviewed_by = $2, reviewed_at = $3, reject_reason = $4 WHERE id = $1", [p.id, p.adminId, now, p.reason!.trim().slice(0, 500)]);
      await db.query("DELETE FROM personal_data WHERE person_id = $1 AND field = $2", [r.person_id, RECOVERY_FIELD]);
    } else {
      const token = newToken();
      await db.query("UPDATE account_recoveries SET status = 'cooling_off', reviewed_by = $2, reviewed_at = $3, apply_after = $4, report_token_hash = $5 WHERE id = $1", [p.id, p.adminId, now, new Date(now.getTime() + COOLING_OFF_MS), hashToken(token)]);
      await alertOld(db, deps, keys, r.person_id, "email (account recovery)", token);
    }
    await appendAudit(db, { actorPersonId: p.adminId, actorRole: "admin", action: `recovery.${p.decision}`, entityType: "account_recovery", entityId: p.id, reason: p.reason ?? (p.decision === "approve" ? "identity checked in person" : null), ...auditCtx(ctx) }, keys);
  });
}

/** Applies approved recoveries after 48 hours: new email in place, everyone signed out, new password required. */
export async function applyDueRecoveries(pool: Pool, now = new Date(), deps: Deps = defaultDeps(), keys: Keys = getKeys()): Promise<number> {
  const due = await pool.query<{ id: string }>("SELECT id FROM account_recoveries WHERE status = 'cooling_off' AND apply_after <= $1", [now]);
  let applied = 0;
  for (const { id } of due.rows) {
    await withTransaction(pool, async (db) => {
      const r = (await db.query<{ person_id: string }>("SELECT person_id FROM account_recoveries WHERE id = $1 AND status = 'cooling_off' AND apply_after <= $2 FOR UPDATE", [id, now])).rows[0];
      if (!r) return;
      const next = await getField(db, r.person_id, RECOVERY_FIELD, keys);
      if (!next) return;
      const old = await getFields(db, r.person_id, ["mobile", "email"], keys);
      await allowContactWrite(db);
      await setField(db, r.person_id, "email", next, { lookup: true }, keys);
      await db.query("DELETE FROM personal_data WHERE person_id = $1 AND field = $2", [r.person_id, RECOVERY_FIELD]);
      await db.query("UPDATE student_credentials SET must_reset = true WHERE person_id = $1", [r.person_id]);
      await db.query("UPDATE account_recoveries SET status = 'applied', applied_at = $2 WHERE id = $1", [id, now]);
      await revokeAllSessions(db, r.person_id, now);
      await appendAudit(db, { actorPersonId: null, action: "recovery.applied", entityType: "account_recovery", entityId: id, subjectPersonId: r.person_id, changes: { email: { before: old.email, after: next } }, reason: "48 hour cooling-off finished" }, keys);
      await notify(deps, { mobile: old.mobile, email: next }, "recovery.complete");
      applied++;
    });
  }
  return applied;
}
