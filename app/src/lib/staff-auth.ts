import type { Pool } from "pg";
import type { Db } from "./db-types";
import { AUTH } from "./auth-config";
import { DomainError } from "./domain-error";
import { auditCtx } from "./request-context";
import type { RequestCtx } from "./request-context";
import { appendAudit } from "./audit";
import { getKeys } from "./crypto";
import type { Keys } from "./crypto";
import { dummyHash, hashPassword, passwordProblems, verifyPassword } from "./password";
import { createPerson, findPersonByLookup, getField, setField } from "./personal-data";
import { STAFF_ROLES } from "./permissions";
import type { Role } from "./permissions";
import { createSession, hashToken, markStepUp, newToken, revokeSession } from "./sessions";
import { newTotpSecret, otpauthUri, verifyTotp } from "./totp";
import { withTransaction } from "./tx";
import { lockRate } from "./rate-limit";
import { assignRole } from "./users";

export class AuthError extends DomainError {
  declare code: "invalid_invite" | "weak_password" | "invalid_code" | "account_exists" | "bad_roles" | "rate_limited";
  constructor(code: AuthError["code"], message: string, public details: string[] = []) {
    super(code, message, code === "rate_limited" ? 429 : 400, { details });
  }
}

export type { RequestCtx };

const isLocked = (lockedUntil: Date | null, now: Date): boolean => lockedUntil !== null && lockedUntil > now;

const loginFail = { ok: false as const, error: "invalid" as const };
export type LoginResult = typeof loginFail | { ok: true; token: string; personId: string; roles: Role[] };


const isStaffRoles = (roles: Role[]) => roles.length > 0 && roles.every((r) => (STAFF_ROLES as Role[]).includes(r));

/** An invite is only for somebody who has not finished setting up: it must never replace a working password and authenticator. */
async function assertNotSetUp(db: Db, personId: string): Promise<void> {
  const done = await db.query("SELECT 1 FROM staff_credentials WHERE person_id = $1 AND totp_enabled_at IS NOT NULL", [personId]);
  if (done.rows.length > 0) throw new AuthError("account_exists", "This person already has an account");
}

/**
 * Finds or creates the person behind a staff invite and stores their name and email (encrypted). Nothing is
 * granted yet. Refuses a person who already has a finished staff account or who is a student.
 */
export async function prepareStaffPerson(db: Db, p: { name: string; email: string }, keys: Keys = getKeys()): Promise<string> {
  let personId = await findPersonByLookup(db, "email", p.email, keys);
  if (personId) {
    if ((await db.query("SELECT 1 FROM users WHERE person_id = $1 AND role = 'student'", [personId])).rows.length > 0) {
      throw new AuthError("bad_roles", "This email belongs to a student, who cannot hold a staff role");
    }
    await assertNotSetUp(db, personId);
  } else {
    personId = await createPerson(db, keys);
    await setField(db, personId, "name", p.name, {}, keys);
    await setField(db, personId, "email", p.email, { lookup: true }, keys);
  }
  return personId;
}

/** Issues the one-time invite token for a prepared person. Only a hash of the token is stored. */
export async function issueInvite(
  db: Db, p: { personId: string; roles: Role[]; invitedBy: string | null }, ctx: RequestCtx = {}, now = new Date(), keys: Keys = getKeys(),
): Promise<{ token: string; expiresAt: Date }> {
  if (!isStaffRoles(p.roles)) throw new AuthError("bad_roles", "Invites are for staff roles only");
  await assertNotSetUp(db, p.personId); // they may have finished with another invite while this one waited for approval
  const token = newToken();
  const expiresAt = new Date(now.getTime() + AUTH.inviteTtlMs);
  const inv = await db.query<{ id: string }>(
    "INSERT INTO staff_invites (person_id, token_hash, roles, invited_by, expires_at, created_at) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
    [p.personId, hashToken(token), p.roles, p.invitedBy, expiresAt, now],
  );
  await appendAudit(db, { actorPersonId: p.invitedBy, action: "staff.invite", entityType: "staff_invite", entityId: inv.rows[0]!.id, subjectPersonId: p.personId, reason: p.roles.join(","), ...auditCtx(ctx) }, keys);
  return { token, expiresAt };
}

/** Creates an invite. Roles are granted only when the person finishes setting up (password + authenticator). */
export async function createStaffInvite(
  pool: Pool,
  p: { invitedBy: string | null; name: string; email: string; roles: Role[] },
  ctx: RequestCtx = {}, now = new Date(), keys: Keys = getKeys(),
): Promise<{ token: string; personId: string; expiresAt: Date }> {
  if (!isStaffRoles(p.roles)) throw new AuthError("bad_roles", "Invites are for staff roles only");
  return withTransaction(pool, async (db) => {
    const personId = await prepareStaffPerson(db, p, keys);
    const { token, expiresAt } = await issueInvite(db, { personId, roles: p.roles, invitedBy: p.invitedBy }, ctx, now, keys);
    return { token, personId, expiresAt };
  });
}

/** The unused, unexpired invite for this link. A link left over from before the person finished setting up is not valid. */
async function liveInvite(db: Db, token: string, now: Date) {
  const { rows } = await db.query<{ id: string; person_id: string; roles: Role[] }>(
    `SELECT id, person_id, roles::text[] AS roles FROM staff_invites i WHERE token_hash = $1 AND accepted_at IS NULL AND expires_at > $2
        AND NOT EXISTS (SELECT 1 FROM staff_credentials c WHERE c.person_id = i.person_id AND c.totp_enabled_at IS NOT NULL) FOR UPDATE OF i`,
    [hashToken(token), now],
  );
  if (!rows[0]) throw new AuthError("invalid_invite", "This invite is invalid or has expired");
  return rows[0];
}

/** Step 1 of setup: choose a password. Returns the authenticator secret to enrol. */
export async function acceptInvite(
  pool: Pool, p: { token: string; password: string }, ctx: RequestCtx = {}, now = new Date(), keys: Keys = getKeys(),
): Promise<{ secret: string; uri: string }> {
  const problems = passwordProblems(p.password);
  if (problems.length > 0) throw new AuthError("weak_password", "Password is not strong enough", problems);
  await liveInvite(pool, p.token, now); // before the slow password hash, so a made-up token costs nothing; checked again under the lock
  const hash = await hashPassword(p.password);
  return withTransaction(pool, async (db) => {
    const inv = await liveInvite(db, p.token, now);
    const secret = newTotpSecret();
    // The condition is for two links used at the same moment: once one has finished, the other changes nothing.
    const saved = await db.query(
      `INSERT INTO staff_credentials (person_id, password_hash, updated_at) VALUES ($1, $2, $3)
       ON CONFLICT (person_id) DO UPDATE SET password_hash = $2, totp_last_step = NULL,
         failed_attempts = 0, locked_until = NULL, updated_at = $3 WHERE staff_credentials.totp_enabled_at IS NULL`,
      [inv.person_id, hash, now],
    );
    if (saved.rowCount === 0) throw new AuthError("invalid_invite", "This invite is invalid or has expired");
    await setField(db, inv.person_id, "totp_secret", secret, {}, keys);
    const email = (await getField(db, inv.person_id, "email", keys)) ?? "staff";
    await appendAudit(db, { actorPersonId: inv.person_id, action: "staff.password_set", entityType: "staff_invite", entityId: inv.id, ...auditCtx(ctx) }, keys);
    return { secret, uri: otpauthUri(secret, email) };
  });
}

/** Step 2 of setup: prove the authenticator works. Only now are the roles granted. */
export async function confirmTotp(
  pool: Pool, p: { token: string; code: string }, ctx: RequestCtx = {}, now = new Date(), keys: Keys = getKeys(),
): Promise<{ personId: string; roles: Role[] }> {
  let failed = false;
  const out = await withTransaction(pool, async (db) => {
    const inv = await liveInvite(db, p.token, now);
    const secret = await getField(db, inv.person_id, "totp_secret", keys);
    const cred = (await db.query<{ locked_until: Date | null; totp_enabled_at: Date | null }>("SELECT locked_until, totp_enabled_at FROM staff_credentials WHERE person_id = $1 FOR UPDATE", [inv.person_id])).rows[0];
    if (!secret || !cred) throw new AuthError("invalid_invite", "Set a password first");
    if (cred.totp_enabled_at) throw new AuthError("invalid_invite", "This invite is invalid or has expired"); // finished with another link just now
    if (isLocked(cred.locked_until, now)) throw new AuthError("rate_limited", "Too many wrong codes. Try again later.");
    const r = verifyTotp(secret, p.code, now.getTime(), null);
    if (!r.ok) {
      await registerFailure(db, inv.person_id, now, ctx, keys);
      failed = true;
      return null;
    }
    await db.query("UPDATE staff_credentials SET totp_enabled_at = $2, totp_last_step = $3, failed_attempts = 0, locked_until = NULL, updated_at = $2 WHERE person_id = $1", [inv.person_id, now, r.step]);
    await db.query("UPDATE staff_invites SET accepted_at = $2 WHERE id = $1", [inv.id, now]);
    await db.query("UPDATE staff_invites SET expires_at = $2 WHERE person_id = $1 AND accepted_at IS NULL AND expires_at > $2", [inv.person_id, now]); // any other link sent to them
    for (const role of inv.roles) await assignRole(db, inv.person_id, role);
    await appendAudit(db, { actorPersonId: inv.person_id, action: "staff.activated", entityType: "staff", entityId: inv.person_id, reason: inv.roles.join(","), ...auditCtx(ctx) }, keys);
    return { personId: inv.person_id, roles: inv.roles };
  });
  if (failed || !out) throw new AuthError("invalid_code", "That code is not correct");
  return out;
}

/** Counts a failed attempt against the account and locks it after too many. */
async function registerFailure(db: Db, personId: string, now: Date, ctx: RequestCtx, keys: Keys): Promise<void> {
  const { rows } = await db.query<{ failed_attempts: number }>(
    "UPDATE staff_credentials SET failed_attempts = failed_attempts + 1 WHERE person_id = $1 RETURNING failed_attempts", [personId],
  );
  if ((rows[0]?.failed_attempts ?? 0) < AUTH.lockAfterFailures) return;
  await db.query("UPDATE staff_credentials SET failed_attempts = 0, locked_until = $2 WHERE person_id = $1", [personId, new Date(now.getTime() + AUTH.lockMs)]);
  await appendAudit(db, { actorPersonId: null, action: "staff.locked", entityType: "staff", entityId: personId, ...auditCtx(ctx) }, keys);
}

/**
 * Takes one of the address's sign-in tries, or returns null when it has had too many failures. The try counts as a failure
 * until the sign-in succeeds, so many at once cannot all pass before the first one is counted.
 */
const takeAttempt = (pool: Pool, ip: string, now: Date): Promise<string | null> =>
  withTransaction(pool, async (db) => {
    await lockRate(db, `staffLoginPerIp:${ip}`);
    const since = new Date(now.getTime() - AUTH.ipWindowMs);
    const recent = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM auth_attempts WHERE ip = $1 AND ok = false AND at > $2", [ip, since]);
    if ((recent.rows[0]?.n ?? 0) >= AUTH.ipFailureLimit) return null;
    return (await db.query<{ id: string }>("INSERT INTO auth_attempts (ip, at, ok) VALUES ($1, $2, false) RETURNING id", [ip, now])).rows[0]!.id;
  });

/**
 * Sign in with password AND authenticator code. Every failure returns the same
 * answer, so the response never reveals whether an account exists or is locked.
 */
export async function login(
  pool: Pool, p: { email: string; password: string; totp: string }, ctx: RequestCtx = {}, now = new Date(), keys: Keys = getKeys(),
): Promise<LoginResult> {
  const attempt = await takeAttempt(pool, ctx.ip ?? "unknown", now);
  if (!attempt) return loginFail;

  return withTransaction(pool, async (db): Promise<LoginResult> => {
    const personId = await findPersonByLookup(db, "email", p.email, keys);
    const cred = personId
      ? (await db.query<{ password_hash: string; totp_enabled_at: Date | null; totp_last_step: string | null; locked_until: Date | null }>(
          "SELECT password_hash, totp_enabled_at, totp_last_step, locked_until FROM staff_credentials WHERE person_id = $1 FOR UPDATE", [personId])).rows[0]
      : undefined;

    const fail = async (reason: string): Promise<LoginResult> => {
      await appendAudit(db, { actorPersonId: null, action: "staff.login_failed", entityType: "staff", entityId: personId ?? "unknown", reason, ...auditCtx(ctx) }, keys);
      return loginFail;
    };

    if (!personId || !cred || !cred.totp_enabled_at) {
      await verifyPassword(p.password, await dummyHash()); // same time as a real account
      return fail("unknown_or_inactive");
    }
    if (isLocked(cred.locked_until, now)) {
      await verifyPassword(p.password, await dummyHash()); // a quick answer would tell that the account exists
      return fail("locked");
    }

    const secret = await getField(db, personId, "totp_secret", keys);
    const passOk = await verifyPassword(p.password, cred.password_hash);
    const totp = secret ? verifyTotp(secret, p.totp, now.getTime(), cred.totp_last_step === null ? null : Number(cred.totp_last_step)) : ({ ok: false } as const);
    const roles = await db.query<{ role: Role }>("SELECT role FROM users WHERE person_id = $1 AND status = 'active' ORDER BY role", [personId]);

    if (!passOk || !totp.ok || roles.rows.length === 0) {
      const res = await fail(!passOk ? "bad_password" : !totp.ok ? "bad_code" : "no_active_role");
      await registerFailure(db, personId, now, ctx, keys);
      return res;
    }

    await db.query("UPDATE staff_credentials SET failed_attempts = 0, locked_until = NULL, last_login_at = $2, totp_last_step = $3 WHERE person_id = $1", [personId, now, totp.step]);
    const { token, sessionId } = await createSession(db, personId, ctx, now);
    await markStepUp(db, sessionId, now); // signing in counts as a fresh check
    await db.query("UPDATE auth_attempts SET ok = true WHERE id = $1", [attempt]);
    await appendAudit(db, { actorPersonId: personId, actorRole: roles.rows.map((r) => r.role).join(","), action: "staff.login", entityType: "session", entityId: sessionId, ...auditCtx(ctx) }, keys);
    return { ok: true, token, personId, roles: roles.rows.map((r) => r.role) };
  });
}

/** "signed_out": too many wrong codes in this session, so it has ended. */
export type StepUpResult = "ok" | "invalid_code" | "signed_out";

/**
 * A fresh authenticator code, required again before sensitive actions after 10 minutes. Wrong codes are counted for this
 * session alone, and too many end it. They are kept apart from failed sign-ins on purpose: anyone who knows the email can
 * lock the account for signing in, and must not be able to stop somebody who is already signed in from confirming.
 */
export async function stepUp(
  pool: Pool, p: { sessionId: string; personId: string; code: string }, ctx: RequestCtx = {}, now = new Date(), keys: Keys = getKeys(),
): Promise<StepUpResult> {
  const wrongCodes = `stepUpWrong:${p.sessionId}`;
  return withTransaction(pool, async (db): Promise<StepUpResult> => {
    const cred = (await db.query<{ totp_last_step: string | null }>("SELECT totp_last_step FROM staff_credentials WHERE person_id = $1 FOR UPDATE", [p.personId])).rows[0];
    await lockRate(db, wrongCodes);
    const count = async () => (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM rate_events WHERE key = $1", [wrongCodes])).rows[0]!.n;
    if ((await count()) >= AUTH.lockAfterFailures) return "signed_out"; // a guess sent at the same time as the last one allowed
    const secret = await getField(db, p.personId, "totp_secret", keys);
    const r = secret && cred ? verifyTotp(secret, p.code, now.getTime(), cred.totp_last_step === null ? null : Number(cred.totp_last_step)) : ({ ok: false } as const);
    if (!r.ok) {
      await db.query("INSERT INTO rate_events (key, at) VALUES ($1, $2)", [wrongCodes, now]);
      const ended = (await count()) >= AUTH.lockAfterFailures;
      if (ended) await revokeSession(db, p.sessionId, now);
      await appendAudit(db, { actorPersonId: p.personId, action: "staff.step_up_failed", entityType: "session", entityId: p.sessionId, reason: ended ? "too many wrong codes: signed out" : null, ...auditCtx(ctx) }, keys);
      return ended ? "signed_out" : "invalid_code";
    }
    await db.query("DELETE FROM rate_events WHERE key = $1", [wrongCodes]);
    await db.query("UPDATE staff_credentials SET totp_last_step = $2 WHERE person_id = $1", [p.personId, r.step]);
    await markStepUp(db, p.sessionId, now);
    await appendAudit(db, { actorPersonId: p.personId, action: "staff.step_up", entityType: "session", entityId: p.sessionId, ...auditCtx(ctx) }, keys);
    return "ok";
  });
}

export async function logout(pool: Pool, sessionId: string, personId: string, ctx: RequestCtx = {}, now = new Date(), keys: Keys = getKeys()) {
  await withTransaction(pool, async (db) => {
    await revokeSession(db, sessionId, now);
    await appendAudit(db, { actorPersonId: personId, action: "staff.logout", entityType: "session", entityId: sessionId, ...auditCtx(ctx) }, keys);
  });
}
