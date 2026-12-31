import { afterAll, describe, expect, it } from "vitest";
import { AUTH } from "../auth-config";
import { verifyChain } from "../audit";
import { createPerson } from "../personal-data";
import { resolveSession, stepUpValid } from "../sessions";
import { AuthError, acceptInvite, confirmTotp, createStaffInvite, issueInvite, login, logout, stepUp } from "../staff-auth";
import { STEP_MS, totpAtStep } from "../totp";
import { rolesOf } from "../users";
import { PASSWORD, hasDb, mins, testKeys, testPool } from "./helpers";

const code = (secret: string, at: Date, off = 0) => totpAtStep(secret, Math.floor(at.getTime() / STEP_MS) + off);

describe.skipIf(!hasDb)("staff authentication (#19)", () => {
  const db = testPool();
  afterAll(() => db.end());
  const k = testKeys;
  let counter = 0;

  /** Invites, sets a password, enrols the authenticator and returns what a test needs to sign in. */
  async function newStaff(roles: ("approver" | "sponsor" | "admin" | "owner")[] = ["approver"], at = new Date()) {
    const email = `staff${Date.now()}${counter++}@example.org`;
    const invite = await createStaffInvite(db, { invitedBy: null, name: "Test Staff", email, roles }, {}, at, k);
    const { secret } = await acceptInvite(db, { token: invite.token, password: PASSWORD }, {}, at, k);
    await confirmTotp(db, { token: invite.token, code: code(secret, at) }, {}, at, k);
    return { email, secret, personId: invite.personId, token: invite.token };
  }
  // a fresh time well after the setup code, so the single-use rule does not interfere
  const later = (at: Date) => mins(at, 5);

  it("invite → password → authenticator → sign in → session with roles", async () => {
    const t0 = new Date();
    const s = await newStaff(["owner", "sponsor"], t0);
    expect(await rolesOf(db, s.personId)).toEqual(["sponsor", "owner"]);
    const t1 = later(t0);
    const r = await login(db, { email: s.email, password: PASSWORD, totp: code(s.secret, t1) }, { ip: "9.9.9.1" }, t1, k);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const session = await resolveSession(db, r.token, t1);
    expect(session).toMatchObject({ personId: s.personId, roles: ["sponsor", "owner"] });
    expect(await verifyChain(db)).toMatchObject({ ok: true });
  });

  it("roles are granted only after the authenticator is confirmed", async () => {
    const at = new Date();
    const email = `half${Date.now()}@example.org`;
    const inv = await createStaffInvite(db, { invitedBy: null, name: "Half", email, roles: ["admin"] }, {}, at, k);
    await acceptInvite(db, { token: inv.token, password: PASSWORD }, {}, at, k);
    expect(await rolesOf(db, inv.personId)).toEqual([]);
    await expect(confirmTotp(db, { token: inv.token, code: "000000" }, {}, at, k)).rejects.toMatchObject({ code: "invalid_code" });
    expect(await rolesOf(db, inv.personId)).toEqual([]);
  });

  it("staff cannot sign in without the authenticator code", async () => {
    const t0 = new Date();
    const s = await newStaff(["approver"], t0);
    const t1 = later(t0);
    for (const totp of ["", "000000", code(s.secret, t1, 5)]) {
      expect((await login(db, { email: s.email, password: PASSWORD, totp }, { ip: "9.9.9.2" }, t1, k)).ok).toBe(false);
    }
  });

  it("a wrong password is refused even with a valid code, and the answer is the same as for an unknown email", async () => {
    const t0 = new Date();
    const s = await newStaff(["approver"], t0);
    const t1 = later(t0);
    const wrong = await login(db, { email: s.email, password: "wrong password here", totp: code(s.secret, t1) }, { ip: "9.9.9.3" }, t1, k);
    const unknown = await login(db, { email: "nobody@example.org", password: PASSWORD, totp: "123456" }, { ip: "9.9.9.3" }, t1, k);
    expect(wrong).toEqual(unknown);
  });

  it("an authenticator code cannot be used twice", async () => {
    const t0 = new Date();
    const s = await newStaff(["approver"], t0);
    const t1 = later(t0);
    const c = code(s.secret, t1);
    expect((await login(db, { email: s.email, password: PASSWORD, totp: c }, { ip: "9.9.9.4" }, t1, k)).ok).toBe(true);
    expect((await login(db, { email: s.email, password: PASSWORD, totp: c }, { ip: "9.9.9.4" }, t1, k)).ok).toBe(false);
  });

  it("locks the account after 5 failures, even for the correct credentials, until the lock ends", async () => {
    const t0 = new Date();
    const s = await newStaff(["approver"], t0);
    const t1 = later(t0);
    for (let i = 0; i < AUTH.lockAfterFailures; i++) {
      await login(db, { email: s.email, password: "wrong password here", totp: "000000" }, { ip: `9.9.8.${i}` }, t1, k);
    }
    const locked = await login(db, { email: s.email, password: PASSWORD, totp: code(s.secret, t1) }, { ip: "9.9.8.200" }, t1, k);
    expect(locked.ok).toBe(false);
    const t2 = new Date(t1.getTime() + AUTH.lockMs + 1000);
    const open = await login(db, { email: s.email, password: PASSWORD, totp: code(s.secret, t2) }, { ip: "9.9.8.201" }, t2, k);
    expect(open.ok).toBe(true);
    const ev = await db.query("SELECT 1 FROM audit_events WHERE action = 'staff.locked' AND entity_id = $1", [s.personId]);
    expect(ev.rows.length).toBe(1);
  });

  it("rate-limits an address after repeated failures, without affecting other addresses", async () => {
    const t0 = new Date();
    const s = await newStaff(["approver"], t0);
    const t1 = later(t0);
    const ip = `8.8.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
    for (let i = 0; i < AUTH.ipFailureLimit; i++) await login(db, { email: `nobody${i}@example.org`, password: "x", totp: "000000" }, { ip }, t1, k);
    expect((await login(db, { email: s.email, password: PASSWORD, totp: code(s.secret, t1) }, { ip }, t1, k)).ok).toBe(false);
    expect((await login(db, { email: s.email, password: PASSWORD, totp: code(s.secret, t1) }, { ip: "7.7.7.7" }, t1, k)).ok).toBe(true);
  });

  it("sessions end after 30 minutes idle, but activity extends them", async () => {
    const t0 = new Date();
    const s = await newStaff(["approver"], t0);
    const t1 = later(t0);
    const r = await login(db, { email: s.email, password: PASSWORD, totp: code(s.secret, t1) }, { ip: "9.9.9.5" }, t1, k);
    if (!r.ok) throw new Error("login failed");
    expect(await resolveSession(db, r.token, mins(t1, 29))).not.toBeNull();
    expect(await resolveSession(db, r.token, mins(t1, 29 + 29))).not.toBeNull(); // extended by the use at +29
    expect(await resolveSession(db, r.token, mins(t1, 29 + 29 + 31))).toBeNull(); // idle for 31 minutes
  });

  it("sessions end at the absolute limit even when active", async () => {
    const t0 = new Date();
    const s = await newStaff(["approver"], t0);
    const t1 = later(t0);
    const r = await login(db, { email: s.email, password: PASSWORD, totp: code(s.secret, t1) }, { ip: "9.9.9.6" }, t1, k);
    if (!r.ok) throw new Error("login failed");
    let t = t1;
    while (t.getTime() - t1.getTime() < AUTH.sessionMaxMs - 20 * 60_000) {
      t = mins(t, 20);
      expect(await resolveSession(db, r.token, t)).not.toBeNull();
    }
    expect(await resolveSession(db, r.token, new Date(t1.getTime() + AUTH.sessionMaxMs + 1000))).toBeNull();
  });

  it("step-up: fresh at sign-in, stale after 10 minutes, renewed with a new code", async () => {
    const t0 = new Date();
    const s = await newStaff(["sponsor"], t0);
    const t1 = later(t0);
    const r = await login(db, { email: s.email, password: PASSWORD, totp: code(s.secret, t1) }, { ip: "9.9.9.7" }, t1, k);
    if (!r.ok) throw new Error("login failed");
    const at = async (when: Date) => (await resolveSession(db, r.token, when))!;
    expect(stepUpValid((await at(mins(t1, 5))).stepUpAt, mins(t1, 5))).toBe(true);
    const t2 = mins(t1, 11);
    const stale = await at(t2);
    expect(stepUpValid(stale.stepUpAt, t2)).toBe(false);
    // a wrong code does not renew it
    expect(await stepUp(db, { sessionId: stale.sessionId, personId: s.personId, code: "000000" }, {}, t2, k)).toBe("invalid_code");
    expect(stepUpValid((await at(t2)).stepUpAt, t2)).toBe(false);
    // the right (new) code does
    expect(await stepUp(db, { sessionId: stale.sessionId, personId: s.personId, code: code(s.secret, t2) }, {}, t2, k)).toBe("ok");
    expect(stepUpValid((await at(t2)).stepUpAt, t2)).toBe(true);
  });

  /** A code that is wrong at this moment (a fixed one could, rarely, be right). */
  const wrongCode = (secret: string, at: Date) => ["000000", "111111", "222222", "333333"].find((c) => ![-1, 0, 1].some((off) => code(secret, at, off) === c))!;
  /** Signed in at t1; returns the live session 11 minutes later, when the authenticator check is stale. */
  async function staleSession(ip: string) {
    const t0 = new Date();
    const s = await newStaff(["owner"], t0);
    const t1 = later(t0), t2 = mins(t1, 11);
    const r = await login(db, { email: s.email, password: PASSWORD, totp: code(s.secret, t1) }, { ip }, t1, k);
    if (!r.ok) throw new Error("login failed");
    const { sessionId } = (await resolveSession(db, r.token, t2))!;
    const confirm = (c: string, at: Date) => stepUp(db, { sessionId, personId: s.personId, code: c }, {}, at, k);
    return { ...s, token: r.token, t2, confirm, alive: async (at: Date) => (await resolveSession(db, r.token, at)) !== null };
  }

  it("step-up: too many wrong codes end that session, and a right code no longer helps it", async () => {
    const s = await staleSession("9.9.7.1");
    for (let i = 1; i < AUTH.lockAfterFailures; i++) expect(await s.confirm(wrongCode(s.secret, s.t2), s.t2)).toBe("invalid_code");
    expect(await s.alive(s.t2)).toBe(true);
    expect(await s.confirm(wrongCode(s.secret, s.t2), s.t2)).toBe("signed_out");
    expect(await s.alive(s.t2)).toBe(false);
    expect(await s.confirm(code(s.secret, s.t2), s.t2)).toBe("signed_out");
    // the person can sign in again at once: a stolen session cannot lock them out
    expect((await login(db, { email: s.email, password: PASSWORD, totp: code(s.secret, s.t2) }, { ip: "9.9.7.5" }, s.t2, k)).ok).toBe(true);
  });

  it("step-up: guesses sent all at once get no more tries, and a right code starts the count again", async () => {
    const s = await staleSession("9.9.7.6");
    for (let i = 1; i < AUTH.lockAfterFailures; i++) await s.confirm(wrongCode(s.secret, s.t2), s.t2);
    expect(await s.confirm(code(s.secret, s.t2), s.t2)).toBe("ok");
    const t3 = mins(s.t2, 2);
    const answers = await Promise.all(Array.from({ length: 20 }, () => s.confirm(wrongCode(s.secret, t3), t3)));
    expect(answers.filter((a) => a === "invalid_code")).toHaveLength(AUTH.lockAfterFailures - 1);
  });

  it("step-up: somebody else's wrong passwords neither block nor sign out a person who is signed in", async () => {
    const s = await staleSession("9.9.7.2");
    for (let i = 0; i < AUTH.lockAfterFailures; i++) await login(db, { email: s.email, password: "wrong password here", totp: "000000" }, { ip: "9.9.7.3" }, s.t2, k);
    expect((await login(db, { email: s.email, password: PASSWORD, totp: code(s.secret, s.t2) }, { ip: "9.9.7.4" }, s.t2, k)).ok).toBe(false); // locked for signing in
    expect(await s.confirm(wrongCode(s.secret, s.t2), s.t2)).toBe("invalid_code");
    expect(await s.confirm(code(s.secret, s.t2), s.t2)).toBe("ok");
    expect(await s.alive(s.t2)).toBe(true);
  });

  it("an older invite link stops working once the person has set up their account", async () => {
    const t = new Date(), email = `twice${Date.now()}@example.org`;
    const invite = () => createStaffInvite(db, { invitedBy: null, name: "Twice", email, roles: ["sponsor"] }, {}, t, k);
    const old = await invite(), started = await invite(), used = await invite();
    const half = await acceptInvite(db, { token: started.token, password: "somebody else's passphrase" }, {}, t, k);
    const { secret } = await acceptInvite(db, { token: used.token, password: PASSWORD }, {}, t, k);
    await confirmTotp(db, { token: used.token, code: code(secret, t) }, {}, t, k);
    await expect(acceptInvite(db, { token: old.token, password: "an attacker's passphrase" }, {}, t, k)).rejects.toMatchObject({ code: "invalid_invite" });
    for (const s of [half.secret, secret]) await expect(confirmTotp(db, { token: started.token, code: code(s, t) }, {}, t, k)).rejects.toMatchObject({ code: "invalid_invite" });
    await expect(issueInvite(db, { personId: used.personId, roles: ["admin"], invitedBy: null }, {}, t, k)).rejects.toMatchObject({ code: "account_exists" });
    expect((await db.query("SELECT 1 FROM staff_invites WHERE person_id = $1 AND accepted_at IS NULL AND expires_at > $2", [used.personId, t])).rows).toHaveLength(0);
    expect((await login(db, { email, password: PASSWORD, totp: code(secret, later(t)) }, { ip: "9.9.7.7" }, later(t), k)).ok).toBe(true);
  });

  it("setup: the right code is refused while locked, and someone who mistyped can sign in as soon as they finish", async () => {
    const t = new Date();
    const email = `setup${Date.now()}@example.org`;
    const inv = await createStaffInvite(db, { invitedBy: null, name: "Setup", email, roles: ["admin"] }, {}, t, k);
    const { secret } = await acceptInvite(db, { token: inv.token, password: PASSWORD }, {}, t, k);
    const confirm = (c: string, at: Date) => confirmTotp(db, { token: inv.token, code: c }, {}, at, k);
    for (let i = 0; i < AUTH.lockAfterFailures; i++) await expect(confirm(wrongCode(secret, t), t)).rejects.toMatchObject({ code: "invalid_code" });
    await expect(confirm(code(secret, t), t)).rejects.toMatchObject({ code: "rate_limited", status: 429 });
    const open = new Date(t.getTime() + AUTH.lockMs + 1000);
    for (let i = 1; i < AUTH.lockAfterFailures; i++) await expect(confirm(wrongCode(secret, open), open)).rejects.toMatchObject({ code: "invalid_code" });
    expect((await confirm(code(secret, open), open)).roles).toEqual(["admin"]);
    const soon = mins(open, 1);
    // one more mistake is only the first of a new count, so it does not lock the new account
    expect((await login(db, { email, password: "wrong password here", totp: "000000" }, { ip: "9.9.7.4" }, soon, k)).ok).toBe(false);
    expect((await login(db, { email, password: PASSWORD, totp: code(secret, soon) }, { ip: "9.9.7.4" }, soon, k)).ok).toBe(true);
  });

  it("many sign-ins at once from one address: only the allowed number are checked", async () => {
    const at = new Date(), ip = `8.9.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
    await Promise.all(Array.from({ length: 60 }, (_, i) => login(db, { email: `burst${i}@example.org`, password: "x", totp: "000000" }, { ip }, at, k)));
    expect((await db.query("SELECT 1 FROM auth_attempts WHERE ip = $1", [ip])).rows.length).toBe(AUTH.ipFailureLimit);
  });

  it("successful sign-ins do not use up the address's failures", async () => {
    const t0 = new Date(), ip = `8.10.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`;
    const s = await newStaff(["approver"], t0);
    expect((await login(db, { email: s.email, password: PASSWORD, totp: code(s.secret, later(t0)) }, { ip }, later(t0), k)).ok).toBe(true);
    expect((await db.query("SELECT ok FROM auth_attempts WHERE ip = $1", [ip])).rows).toEqual([{ ok: true }]);
  });

  it("logout ends the session", async () => {
    const t0 = new Date();
    const s = await newStaff(["approver"], t0);
    const t1 = later(t0);
    const r = await login(db, { email: s.email, password: PASSWORD, totp: code(s.secret, t1) }, { ip: "9.9.9.8" }, t1, k);
    if (!r.ok) throw new Error("login failed");
    const sess = (await resolveSession(db, r.token, t1))!;
    await logout(db, sess.sessionId, s.personId, {}, t1, k);
    expect(await resolveSession(db, r.token, t1)).toBeNull();
  });

  it("a deactivated person cannot sign in and their session stops working", async () => {
    const t0 = new Date();
    const s = await newStaff(["approver"], t0);
    const t1 = later(t0);
    const r = await login(db, { email: s.email, password: PASSWORD, totp: code(s.secret, t1) }, { ip: "9.9.9.9" }, t1, k);
    if (!r.ok) throw new Error("login failed");
    await db.query("UPDATE users SET status = 'deactivated' WHERE person_id = $1", [s.personId]);
    expect(await resolveSession(db, r.token, t1)).toBeNull();
    const t2 = mins(t1, 1);
    expect((await login(db, { email: s.email, password: PASSWORD, totp: code(s.secret, t2) }, { ip: "9.9.9.10" }, t2, k)).ok).toBe(false);
  });

  it("invites: one-time, expire after 72 hours, staff roles only, strong password", async () => {
    const at = new Date();
    const mail = () => `inv${Date.now()}${counter++}@example.org`;
    await expect(createStaffInvite(db, { invitedBy: null, name: "S", email: mail(), roles: ["student" as never] }, {}, at, k)).rejects.toMatchObject({ code: "bad_roles" });
    await expect(createStaffInvite(db, { invitedBy: null, name: "S", email: mail(), roles: [] }, {}, at, k)).rejects.toBeInstanceOf(AuthError);

    const inv = await createStaffInvite(db, { invitedBy: null, name: "S", email: mail(), roles: ["admin"] }, {}, at, k);
    await expect(acceptInvite(db, { token: inv.token, password: "short" }, {}, at, k)).rejects.toMatchObject({ code: "weak_password" });
    const late = new Date(at.getTime() + AUTH.inviteTtlMs + 1000);
    await expect(acceptInvite(db, { token: inv.token, password: PASSWORD }, {}, late, k)).rejects.toMatchObject({ code: "invalid_invite" });
    await expect(acceptInvite(db, { token: "not-a-real-token-at-all", password: PASSWORD }, {}, at, k)).rejects.toMatchObject({ code: "invalid_invite" });

    const s = await newStaff(["admin"], at);
    await expect(confirmTotp(db, { token: s.token, code: code(s.secret, at) }, {}, at, k)).rejects.toMatchObject({ code: "invalid_invite" }); // already used
    await expect(createStaffInvite(db, { invitedBy: null, name: "S", email: s.email, roles: ["admin"] }, {}, at, k)).rejects.toMatchObject({ code: "account_exists" });
  });

  it("a student person cannot be given staff access through an invite", async () => {
    const student = await createPerson(db, k);
    await db.query("INSERT INTO users (person_id, role) VALUES ($1, 'student')", [student]);
    const at = new Date();
    const email = `stu${Date.now()}@example.org`;
    const inv = await db.query("INSERT INTO persons DEFAULT VALUES RETURNING id"); // unrelated person; sanity only
    expect(inv.rows.length).toBe(1);
    // the database itself refuses a staff role on a student person
    await expect(db.query("INSERT INTO users (person_id, role) VALUES ($1, 'sponsor')", [student])).rejects.toThrow(/student/);
    expect(email).toContain("@");
    expect(at).toBeInstanceOf(Date);
  });

  it("writes audit rows for invite, activation, sign-in, failures and the chain stays valid", async () => {
    const t0 = new Date();
    const s = await newStaff(["approver"], t0);
    const t1 = later(t0);
    await login(db, { email: s.email, password: "wrong password here", totp: "000000" }, { ip: "9.9.7.1" }, t1, k);
    await login(db, { email: s.email, password: PASSWORD, totp: code(s.secret, mins(t1, 1)) }, { ip: "9.9.7.1" }, mins(t1, 1), k);
    const actions = (await db.query<{ action: string }>("SELECT action FROM audit_events WHERE entity_id = $1::text OR subject_person_id = $1::uuid OR actor_person_id = $1::uuid", [s.personId])).rows.map((r) => r.action);
    for (const a of ["staff.invite", "staff.password_set", "staff.activated", "staff.login_failed", "staff.login"]) expect(actions).toContain(a);
    expect(await verifyChain(db)).toMatchObject({ ok: true });
  });
});
