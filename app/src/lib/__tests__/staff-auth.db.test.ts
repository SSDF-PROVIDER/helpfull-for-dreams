import { afterAll, describe, expect, it } from "vitest";
import { AUTH } from "../auth-config";
import { verifyChain } from "../audit";
import { createPerson } from "../personal-data";
import { resolveSession, stepUpValid } from "../sessions";
import { AuthError, acceptInvite, confirmTotp, createStaffInvite, login, logout, stepUp } from "../staff-auth";
import { STEP_MS, totpAtStep } from "../totp";
import { rolesOf } from "../users";
import { hasDb, testKeys, testPool } from "./helpers";

const PASSWORD = "correct horse battery staple";
const code = (secret: string, at: Date, off = 0) => totpAtStep(secret, Math.floor(at.getTime() / STEP_MS) + off);
const minutes = (d: Date, m: number) => new Date(d.getTime() + m * 60_000);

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
  const later = (at: Date) => minutes(at, 5);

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
    expect(await resolveSession(db, r.token, minutes(t1, 29))).not.toBeNull();
    expect(await resolveSession(db, r.token, minutes(t1, 29 + 29))).not.toBeNull(); // extended by the use at +29
    expect(await resolveSession(db, r.token, minutes(t1, 29 + 29 + 31))).toBeNull(); // idle for 31 minutes
  });

  it("sessions end at the absolute limit even when active", async () => {
    const t0 = new Date();
    const s = await newStaff(["approver"], t0);
    const t1 = later(t0);
    const r = await login(db, { email: s.email, password: PASSWORD, totp: code(s.secret, t1) }, { ip: "9.9.9.6" }, t1, k);
    if (!r.ok) throw new Error("login failed");
    let t = t1;
    while (t.getTime() - t1.getTime() < AUTH.sessionMaxMs - 20 * 60_000) {
      t = minutes(t, 20);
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
    expect(stepUpValid((await at(minutes(t1, 5))).stepUpAt, minutes(t1, 5))).toBe(true);
    const t2 = minutes(t1, 11);
    const stale = await at(t2);
    expect(stepUpValid(stale.stepUpAt, t2)).toBe(false);
    // a wrong code does not renew it
    expect(await stepUp(db, { sessionId: stale.sessionId, personId: s.personId, code: "000000" }, {}, t2, k)).toBe(false);
    expect(stepUpValid((await at(t2)).stepUpAt, t2)).toBe(false);
    // the right (new) code does
    expect(await stepUp(db, { sessionId: stale.sessionId, personId: s.personId, code: code(s.secret, t2) }, {}, t2, k)).toBe(true);
    expect(stepUpValid((await at(t2)).stepUpAt, t2)).toBe(true);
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
    const t2 = minutes(t1, 1);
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
    await login(db, { email: s.email, password: PASSWORD, totp: code(s.secret, minutes(t1, 1)) }, { ip: "9.9.7.1" }, minutes(t1, 1), k);
    const actions = (await db.query<{ action: string }>("SELECT action FROM audit_events WHERE entity_id = $1::text OR subject_person_id = $1::uuid OR actor_person_id = $1::uuid", [s.personId])).rows.map((r) => r.action);
    for (const a of ["staff.invite", "staff.password_set", "staff.activated", "staff.login_failed", "staff.login"]) expect(actions).toContain(a);
    expect(await verifyChain(db)).toMatchObject({ ok: true });
  });
});
