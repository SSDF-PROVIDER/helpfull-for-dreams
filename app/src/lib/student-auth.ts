import type { Pool } from "pg";
import type { Db } from "./db-types";
import { AUTH } from "./auth-config";
import { appendAudit } from "./audit";
import { getKeys } from "./crypto";
import type { Keys } from "./crypto";
import { DeliveryNotConfigured, getDelivery } from "./delivery";
import { OTP, StudentAuthError, auditCtx, checkOtp, issueOtp } from "./otp";
import type { Ctx, Deps } from "./otp";
import { statusFor } from "./lifecycle";
import { isEmail, nameKey, normalizeEmail, normalizeMobile, normalizeSecret } from "./identity";
import { dummyHash, hashPassword, passwordProblems, verifyPassword } from "./password";
import { findPersonByLookup, getField, getFields, setField } from "./personal-data";
import { allow } from "./rate-limit";
import { createSession, hashToken, newToken, revokeAllSessions } from "./sessions";
import { withTransaction } from "./tx";
import { assignRole } from "./users";

/** Student sign-up, sign-in and password reset (issue #20). Staff sign-in is in staff-auth.ts. */
export { OTP, StudentAuthError } from "./otp";
export type { Ctx, Deps } from "./otp";
const hourMs = 3_600_000;

/**
 * Turns a verified person into an ACTIVE student. Shared by the normal sign-up and the fallback
 * approval. The temporary sign-up copies of the contact details become the verified ones.
 */
export async function activateStudent(
  db: Db, keys: Keys,
  p: { personId: string; passingYear: number; source: "roll_list" | "fallback"; passwordHash: string; now: Date },
): Promise<void> {
  const mobile = await getField(db, p.personId, "signup_mobile", keys);
  const email = await getField(db, p.personId, "signup_email", keys);
  await db.query("SELECT set_config('app.allow_contact_write', 'on', true)"); // first-time contact setup
  if (mobile) await setField(db, p.personId, "mobile", mobile, { lookup: true }, keys);
  if (email) await setField(db, p.personId, "email", email, { lookup: true }, keys);
  await db.query("DELETE FROM personal_data WHERE person_id = $1 AND field IN ('signup_mobile','signup_email')", [p.personId]);
  // A student whose passing year is already past starts as graduated (or expired), so the claim window is right from day one.
  await db.query("INSERT INTO students (person_id, passing_year, status, source, activated_at) VALUES ($1,$2,$3,$4,$5)", [p.personId, p.passingYear, await statusFor(db, p.passingYear, p.now), p.source, p.now]);
  await db.query("INSERT INTO student_credentials (person_id, password_hash) VALUES ($1,$2)", [p.personId, p.passwordHash]);
  await assignRole(db, p.personId, "student");
}

export type StartResult =
  | { status: "otp_sent"; signupToken: string; channels: ("sms" | "email")[] }
  | { status: "not_matched" } // wrong or unknown details: same answer for every cause (fallback upload is offered by the caller)
  | { status: "already_registered" }
  | { status: "rate_limited" };

export interface SignupInput {
  studentId: string; name: string; passingYear: number; secondSecret: string; mobile: string; email?: string; password: string;
}

/**
 * Step 1. Checks the details against the roll list (student ID + name + passing year + second
 * secret, and the mobile number when the college supplied one) and sends the code. The answer for
 * a wrong detail is always "not_matched", so nobody can learn which part was wrong.
 */
export async function signupStart(
  pool: Pool, i: SignupInput, ctx: Ctx = {}, now = new Date(), deps: Deps = { delivery: getDelivery() }, keys: Keys = getKeys(),
): Promise<StartResult> {
  const problems = passwordProblems(i.password);
  const mobile = normalizeMobile(i.mobile);
  const email = i.email ? normalizeEmail(i.email) : null;
  if (!mobile) problems.push("mobile number is not a valid Indian mobile number");
  if (email && !isEmail(email)) problems.push("email is not valid");
  if (problems.length > 0) throw new StudentAuthError("invalid_input", "Some details are not valid", problems);

  if (!(await allow(pool, `signup:ip:${ctx.ip ?? "unknown"}`, OTP.startsPerIpPerHour, hourMs, now))) return { status: "rate_limited" };

  const personId = await findPersonByLookup(pool, "student_id", i.studentId, keys);
  const entry = personId ? (await pool.query<{ passing_year: number; has_second_secret: boolean }>("SELECT passing_year, has_second_secret FROM roll_list_entries WHERE person_id = $1", [personId])).rows[0] : undefined;
  let matched = false;
  if (personId && entry && entry.has_second_secret) {
    const f = await getFields(pool, personId, ["name", "second_secret", "roll_mobile"], keys);
    matched =
      nameKey(i.name) === nameKey(f.name ?? "") &&
      entry.passing_year === i.passingYear &&
      normalizeSecret(i.secondSecret) === f.second_secret &&
      (f.roll_mobile === null || f.roll_mobile === mobile);
  }
  if (!matched || !personId) {
    await withTransaction(pool, (db) => appendAudit(db, { action: "student.signup_not_matched", entityType: "signup", entityId: "unknown", ...auditCtx(ctx) }, keys));
    return { status: "not_matched" };
  }

  const registered = await pool.query("SELECT 1 FROM students WHERE person_id = $1", [personId]);
  if (registered.rows.length > 0) return { status: "already_registered" };
  if (!(await allow(pool, `otp:person:${personId}`, OTP.sendsPerPersonPerHour, hourMs, now))) return { status: "rate_limited" };

  const hash = await hashPassword(i.password);
  return withTransaction(pool, async (db): Promise<StartResult> => {
    await setField(db, personId, "signup_mobile", mobile!, {}, keys);
    if (email) await setField(db, personId, "signup_email", email, {}, keys);
    const { sent } = await issueOtp(db, deps, keys, personId, "signup", mobile, email, now);
    const token = newToken();
    await db.query("UPDATE student_signups SET status = 'done' WHERE person_id = $1 AND status = 'otp_pending'", [personId]);
    await db.query(
      "INSERT INTO student_signups (token_hash, person_id, password_hash, created_at, expires_at) VALUES ($1,$2,$3,$4,$5)",
      [hashToken(token), personId, hash, now, new Date(now.getTime() + OTP.ttlMs)],
    );
    await appendAudit(db, { action: "student.otp_sent", entityType: "student", entityId: personId, reason: sent.join(","), ...auditCtx(ctx) }, keys);
    return { status: "otp_sent", signupToken: token, channels: sent };
  });
}

export type VerifyResult = { ok: true; token: string; personId: string } | { ok: false };

/** Step 2. The right code makes the account ACTIVE immediately (no admin step) and signs the student in. */
export async function signupVerify(
  pool: Pool, p: { signupToken: string; code: string }, ctx: Ctx = {}, now = new Date(), keys: Keys = getKeys(),
): Promise<VerifyResult> {
  return withTransaction(pool, async (db): Promise<VerifyResult> => {
    const s = (await db.query<{ id: string; person_id: string; password_hash: string }>(
      "SELECT id, person_id, password_hash FROM student_signups WHERE token_hash = $1 AND status = 'otp_pending' AND expires_at > $2 FOR UPDATE",
      [hashToken(p.signupToken), now],
    )).rows[0];
    if (!s) return { ok: false };
    if (!(await checkOtp(db, keys, s.person_id, "signup", p.code, now))) return { ok: false };

    // The roll list gives the passing year; the student's typed value only had to match it.
    const entry = (await db.query<{ passing_year: number }>("SELECT passing_year FROM roll_list_entries WHERE person_id = $1", [s.person_id])).rows[0];
    if (!entry) return { ok: false };
    await activateStudent(db, keys, { personId: s.person_id, passingYear: entry.passing_year, source: "roll_list", passwordHash: s.password_hash, now });
    await db.query("UPDATE student_signups SET status = 'done' WHERE id = $1", [s.id]);
    const { token, sessionId } = await createSession(db, s.person_id, ctx, now);
    await appendAudit(db, { actorPersonId: s.person_id, actorRole: "student", action: "student.activated", entityType: "student", entityId: s.person_id, reason: `session ${sessionId}`, ...auditCtx(ctx) }, keys);
    return { ok: true, token, personId: s.person_id };
  });
}

export type StudentLogin = { ok: false } | { ok: true; token: string; personId: string };

/** Student ID + password. Same answer for every failure; 5 failures lock the account for 15 minutes. */
export async function studentLogin(
  pool: Pool, p: { studentId: string; password: string }, ctx: Ctx = {}, now = new Date(), keys: Keys = getKeys(),
): Promise<StudentLogin> {
  if (!(await allow(pool, `student_login:ip:${ctx.ip ?? "unknown"}`, OTP.loginPerIpPer15Min, 15 * 60_000, now))) return { ok: false };
  return withTransaction(pool, async (db): Promise<StudentLogin> => {
    const personId = await findPersonByLookup(db, "student_id", p.studentId, keys);
    const row = personId
      ? (await db.query<{ password_hash: string; locked_until: Date | null; must_reset: boolean; status: string; user_status: string | null }>(
          `SELECT c.password_hash, c.locked_until, c.must_reset, s.status, u.status AS user_status
             FROM student_credentials c JOIN students s USING (person_id)
             LEFT JOIN users u ON u.person_id = c.person_id AND u.role = 'student'
            WHERE c.person_id = $1 FOR UPDATE OF c`, [personId])).rows[0]
      : undefined;
    const fail = async (reason: string): Promise<StudentLogin> => {
      await appendAudit(db, { action: "student.login_failed", entityType: "student", entityId: personId ?? "unknown", reason, ...auditCtx(ctx) }, keys);
      return { ok: false };
    };
    if (!personId || !row) { await verifyPassword(p.password, await dummyHash()); return fail("unknown"); }
    if (row.locked_until && row.locked_until > now) return fail("locked");
    const ok = await verifyPassword(p.password, row.password_hash);
    if (!ok || row.must_reset || row.status === "suspended" || row.user_status !== "active") {
      const r = await fail(!ok ? "bad_password" : "not_allowed");
      if (!ok) {
        const upd = await db.query<{ failed_attempts: number }>("UPDATE student_credentials SET failed_attempts = failed_attempts + 1 WHERE person_id = $1 RETURNING failed_attempts", [personId]);
        if ((upd.rows[0]?.failed_attempts ?? 0) >= AUTH.lockAfterFailures) {
          await db.query("UPDATE student_credentials SET failed_attempts = 0, locked_until = $2 WHERE person_id = $1", [personId, new Date(now.getTime() + AUTH.lockMs)]);
          await appendAudit(db, { action: "student.locked", entityType: "student", entityId: personId, ...auditCtx(ctx) }, keys);
        }
      }
      return r;
    }
    await db.query("UPDATE student_credentials SET failed_attempts = 0, locked_until = NULL, last_login_at = $2 WHERE person_id = $1", [personId, now]);
    const { token, sessionId } = await createSession(db, personId, ctx, now);
    await appendAudit(db, { actorPersonId: personId, actorRole: "student", action: "student.login", entityType: "session", entityId: sessionId, ...auditCtx(ctx) }, keys);
    return { ok: true, token, personId };
  });
}

/** Forgot password, step 1. Always answers the same, whether or not the student exists. */
export async function forgotStart(
  pool: Pool, p: { studentId: string }, ctx: Ctx = {}, now = new Date(), deps: Deps = { delivery: getDelivery() }, keys: Keys = getKeys(),
): Promise<void> {
  if (!(await allow(pool, `reset:ip:${ctx.ip ?? "unknown"}`, OTP.startsPerIpPerHour, hourMs, now))) return;
  const personId = await findPersonByLookup(pool, "student_id", p.studentId, keys);
  if (!personId) return;
  const active = await pool.query("SELECT 1 FROM students s JOIN student_credentials c USING (person_id) WHERE s.person_id = $1 AND s.status <> 'suspended'", [personId]);
  if (active.rows.length === 0) return;
  if (!(await allow(pool, `otp:person:${personId}`, OTP.sendsPerPersonPerHour, hourMs, now))) return;
  const f = await getFields(pool, personId, ["mobile", "email"], keys);
  try {
    await withTransaction(pool, async (db) => {
      const { sent } = await issueOtp(db, deps, keys, personId, "reset", f.mobile, f.email, now);
      await appendAudit(db, { action: "student.reset_otp_sent", entityType: "student", entityId: personId, reason: sent.join(","), ...auditCtx(ctx) }, keys);
    });
  } catch (e) {
    if (!(e instanceof StudentAuthError) && !(e instanceof DeliveryNotConfigured)) throw e; // delivery problems are not shown to the caller
  }
}

/** Forgot password, step 2. A valid code sets the new password and signs the student out everywhere. */
export async function forgotReset(
  pool: Pool, p: { studentId: string; code: string; newPassword: string }, ctx: Ctx = {}, now = new Date(), keys: Keys = getKeys(),
): Promise<boolean> {
  const problems = passwordProblems(p.newPassword);
  if (problems.length > 0) throw new StudentAuthError("invalid_input", "Password is not strong enough", problems);
  const hash = await hashPassword(p.newPassword);
  return withTransaction(pool, async (db) => {
    const personId = await findPersonByLookup(db, "student_id", p.studentId, keys);
    if (!personId) return false;
    if (!(await checkOtp(db, keys, personId, "reset", p.code, now))) return false;
    await db.query("UPDATE student_credentials SET password_hash = $2, failed_attempts = 0, locked_until = NULL, must_reset = false WHERE person_id = $1", [personId, hash]);
    await revokeAllSessions(db, personId, now);
    await appendAudit(db, { actorPersonId: personId, actorRole: "student", action: "student.password_reset", entityType: "student", entityId: personId, ...auditCtx(ctx) }, keys);
    return true;
  });
}
