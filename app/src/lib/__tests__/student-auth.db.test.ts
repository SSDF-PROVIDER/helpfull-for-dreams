import { afterAll, describe, expect, it } from "vitest";
import { verifyChain } from "../audit";
import type { Delivery, Message } from "../delivery";
import { DeliveryNotConfigured } from "../delivery";
import { findPersonByLookup, getField } from "../personal-data";
import { createPerson } from "../personal-data";
import { confirmImport, previewImport } from "../roll-list";
import { resolveSession } from "../sessions";
import { OTP, forgotReset, forgotStart, signupStart, signupVerify, studentLogin } from "../student-auth";
import type { SignupInput } from "../student-auth";
import { rolesOf } from "../users";
import { hasDb, testKeys, testPool, uid } from "./helpers";

const k = testKeys;
const PASSWORD = "correct horse battery staple";
const mins = (d: Date, m: number) => new Date(d.getTime() + m * 60_000);
let ipn = Math.floor(Math.random() * 60_000); // different on every run, so rate-limit counters from earlier runs cannot interfere
const ip = () => `10.77.${Math.floor(ipn / 250) % 250}.${ipn++ % 250}`;

class Capture implements Delivery {
  messages: Message[] = [];
  failSms = false;
  failEmail = false;
  async send(m: Message) {
    if (m.channel === "sms" && this.failSms) throw new Error("sms down");
    if (m.channel === "email" && this.failEmail) throw new Error("email down");
    this.messages.push(m);
  }
  last(channel: "sms" | "email") { return this.messages.filter((m) => m.channel === channel).at(-1)?.body.slice(0, 6) ?? ""; }
}

describe.skipIf(!hasDb)("student sign-up and sign-in (#20)", () => {
  const db = testPool();
  afterAll(() => db.end());

  /** Puts one student on the roll list and returns the details the student would type. */
  async function onRollList(opts: { secret?: string | null; mobile?: string | null; year?: number } = {}) {
    const id = uid();
    const secret = opts.secret === undefined ? "2003-05-04" : opts.secret;
    const mobile = opts.mobile === undefined ? null : opts.mobile;
    const year = opts.year ?? 2027;
    const admin = await createPerson(db, k);
    const csv = `student_id,name,passing_year,dob,mobile\n${id},Priya Sharma,${year},${secret ?? ""},${mobile ?? ""}\n`;
    const { batchId } = await previewImport(db, { csv, uploadedBy: admin }, {}, k);
    await confirmImport(db, { batchId, confirmedBy: admin }, {}, k);
    const input: SignupInput = { studentId: id, name: "sharma priya", passingYear: year, secondSecret: "04/05/2003", mobile: mobile ?? "9876543210", email: "priya@example.org", password: PASSWORD };
    return { id, input };
  }
  const start = (i: SignupInput, d: Capture, now = new Date(), a = ip()) => signupStart(db, i, { ip: a }, now, { delivery: d }, k);

  async function activated() {
    const d = new Capture();
    const { id, input } = await onRollList();
    const now = new Date();
    const r = await start(input, d, now);
    if (r.status !== "otp_sent") throw new Error("start failed");
    const v = await signupVerify(db, { signupToken: r.signupToken, code: d.last("sms") }, {}, now, k);
    if (!v.ok) throw new Error("verify failed");
    return { id, input, d, now, personId: v.personId, token: v.token };
  }

  it("a matching student gets a code by SMS and email, and the right code makes the account ACTIVE with no admin step", async () => {
    const d = new Capture();
    const { id, input } = await onRollList();
    const now = new Date();
    const r = await start(input, d, now);
    expect(r).toMatchObject({ status: "otp_sent", channels: ["sms", "email"] });
    expect(d.last("sms")).toBe(d.last("email")); // one code, both channels
    if (r.status !== "otp_sent") return;
    const v = await signupVerify(db, { signupToken: r.signupToken, code: d.last("sms") }, {}, now, k);
    expect(v.ok).toBe(true);
    if (!v.ok) return;
    expect(await rolesOf(db, v.personId)).toEqual(["student"]);
    expect((await db.query("SELECT status, source FROM students WHERE person_id = $1", [v.personId])).rows[0]).toEqual({ status: "active", source: "roll_list" });
    expect(await getField(db, v.personId, "mobile", k)).toBe("9876543210");
    expect(await getField(db, v.personId, "signup_mobile", k)).toBeNull(); // temporary copy removed
    expect(await resolveSession(db, v.token, now)).toMatchObject({ personId: v.personId, roles: ["student"] });
    expect(await findPersonByLookup(db, "student_id", id, k)).toBe(v.personId);
  });

  it("the passing year is taken from the roll list; a different typed year is not a match", async () => {
    const d = new Capture();
    const { input } = await onRollList({ year: 2027 });
    expect(await start({ ...input, passingYear: 2028 }, d)).toEqual({ status: "not_matched" });
    expect(d.messages).toHaveLength(0);
    const ok = await start(input, d);
    if (ok.status !== "otp_sent") throw new Error("expected otp");
    const v = await signupVerify(db, { signupToken: ok.signupToken, code: d.last("sms") }, {}, new Date(), k);
    if (!v.ok) throw new Error("verify");
    expect((await db.query("SELECT passing_year FROM students WHERE person_id = $1", [v.personId])).rows[0].passing_year).toBe(2027);
  });

  it("a wrong second secret, wrong name or unknown ID all give the same 'not matched' answer and send nothing", async () => {
    const d = new Capture();
    const { input } = await onRollList();
    const answers = [
      await start({ ...input, secondSecret: "01/01/1999" }, d),
      await start({ ...input, name: "Someone Else" }, d),
      await start({ ...input, studentId: "NO-SUCH-STUDENT" }, d),
    ];
    for (const a of answers) expect(a).toEqual({ status: "not_matched" });
    expect(d.messages).toHaveLength(0);
  });

  it("a student whose roll-list row has no second secret cannot sign up automatically", async () => {
    const d = new Capture();
    const { input } = await onRollList({ secret: null });
    expect(await start(input, d)).toEqual({ status: "not_matched" });
  });

  it("when the college supplied a mobile number, a different number is refused", async () => {
    const d = new Capture();
    const { input } = await onRollList({ mobile: "9876500009" });
    expect(await start({ ...input, mobile: "9123456780" }, d)).toEqual({ status: "not_matched" });
    expect(await start({ ...input, mobile: "+91 98765 00009" }, d)).toMatchObject({ status: "otp_sent" });
  });

  it("weak passwords and bad contact details are refused with reasons", async () => {
    const { input } = await onRollList();
    await expect(start({ ...input, password: "short" }, new Capture())).rejects.toMatchObject({ code: "invalid_input" });
    await expect(start({ ...input, mobile: "12345" }, new Capture())).rejects.toMatchObject({ code: "invalid_input" });
    await expect(start({ ...input, email: "nope" }, new Capture())).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("an existing account is refused (duplicate student ID) once the details match", async () => {
    const { input } = await activated();
    expect(await start(input, new Capture())).toEqual({ status: "already_registered" });
  });

  it("codes expire after 10 minutes, wrong codes are counted, and 5 wrong tries kill the code", async () => {
    const d = new Capture();
    const { input } = await onRollList();
    const now = new Date();
    const r = await start(input, d, now);
    if (r.status !== "otp_sent") throw new Error("expected otp");
    const code = d.last("sms");
    expect((await signupVerify(db, { signupToken: r.signupToken, code }, {}, mins(now, 11), k)).ok).toBe(false); // expired
    for (let i = 0; i < OTP.maxAttempts; i++) expect((await signupVerify(db, { signupToken: r.signupToken, code: "000000" }, {}, now, k)).ok).toBe(false);
    expect((await signupVerify(db, { signupToken: r.signupToken, code }, {}, now, k)).ok).toBe(false); // right code, but already burned
  });

  it("a code cannot be used twice, and a new code replaces the old one", async () => {
    const d = new Capture();
    const { input } = await onRollList();
    const now = new Date();
    const a = await start(input, d, now);
    const first = d.last("sms");
    const b = await start(input, d, mins(now, 1));
    if (a.status !== "otp_sent" || b.status !== "otp_sent") throw new Error("expected otp");
    expect((await signupVerify(db, { signupToken: a.signupToken, code: first }, {}, mins(now, 2), k)).ok).toBe(false); // old token and code
    expect((await signupVerify(db, { signupToken: b.signupToken, code: d.last("sms") }, {}, mins(now, 2), k)).ok).toBe(true);
  });

  it("falls back to email when SMS is down, and says so when nothing can be sent", async () => {
    const d = new Capture();
    d.failSms = true;
    const { input } = await onRollList();
    const r = await start(input, d);
    expect(r).toMatchObject({ status: "otp_sent", channels: ["email"] });
    d.failEmail = true;
    const { input: i2 } = await onRollList();
    await expect(start(i2, d)).rejects.toMatchObject({ code: "delivery_failed" });
    const noEmail = await onRollList();
    await expect(start({ ...noEmail.input, email: undefined }, d)).rejects.toThrow();
  });

  it("limits code requests per student (5 an hour) and per address", async () => {
    const d = new Capture();
    const { input } = await onRollList();
    const now = new Date();
    const busyA = ip();
    const results: string[] = [];
    for (let i = 0; i < OTP.sendsPerPersonPerHour + 1; i++) results.push((await start(input, d, mins(now, i), busyA)).status);
    expect(results.slice(0, OTP.sendsPerPersonPerHour)).toEqual(Array(OTP.sendsPerPersonPerHour).fill("otp_sent"));
    expect(results.at(-1)).toBe("rate_limited");
    const busy = ip();
    for (let i = 0; i < OTP.startsPerIpPerHour; i++) await start({ ...input, studentId: `X${i}` }, d, now, busy);
    expect(await start(input, d, now, busy)).toEqual({ status: "rate_limited" });
  });

  it("students sign in with student ID and password; every failure looks the same", async () => {
    const { id, now } = await activated();
    const t = mins(now, 1);
    const good = await studentLogin(db, { studentId: id, password: PASSWORD }, { ip: ip() }, t, k);
    expect(good.ok).toBe(true);
    const wrong = await studentLogin(db, { studentId: id, password: "wrong password here" }, { ip: ip() }, t, k);
    const unknown = await studentLogin(db, { studentId: "NOBODY", password: PASSWORD }, { ip: ip() }, t, k);
    expect(wrong).toEqual(unknown);
  });

  it("locks the account after 5 wrong passwords until the lock ends", async () => {
    const { id, now } = await activated();
    const t = mins(now, 1);
    for (let i = 0; i < 5; i++) await studentLogin(db, { studentId: id, password: "wrong password here" }, { ip: ip() }, t, k);
    expect((await studentLogin(db, { studentId: id, password: PASSWORD }, { ip: ip() }, t, k)).ok).toBe(false);
    expect((await studentLogin(db, { studentId: id, password: PASSWORD }, { ip: ip() }, mins(t, 16), k)).ok).toBe(true);
  });

  it("a suspended student cannot sign in", async () => {
    const { id, personId, now } = await activated();
    await db.query("UPDATE students SET status = 'suspended' WHERE person_id = $1", [personId]);
    expect((await studentLogin(db, { studentId: id, password: PASSWORD }, { ip: ip() }, mins(now, 1), k)).ok).toBe(false);
  });

  it("forgot password: a code by SMS and email resets it and signs the student out everywhere", async () => {
    const { id, now, token } = await activated();
    const d = new Capture();
    const t = mins(now, 2);
    await forgotStart(db, { studentId: id }, { ip: ip() }, t, { delivery: d }, k);
    expect(d.messages.map((m) => m.channel).sort()).toEqual(["email", "sms"]);
    const code = d.last("sms");
    expect(await forgotReset(db, { studentId: id, code: "000000", newPassword: "a brand new passphrase" }, {}, t, k)).toBe(false);
    await expect(forgotReset(db, { studentId: id, code, newPassword: "short" }, {}, t, k)).rejects.toMatchObject({ code: "invalid_input" });
    expect(await forgotReset(db, { studentId: id, code, newPassword: "a brand new passphrase" }, {}, t, k)).toBe(true);
    expect(await forgotReset(db, { studentId: id, code, newPassword: "another new passphrase" }, {}, t, k)).toBe(false); // used once
    expect(await resolveSession(db, token, mins(t, 1))).toBeNull(); // old session ended
    expect((await studentLogin(db, { studentId: id, password: PASSWORD }, { ip: ip() }, mins(t, 1), k)).ok).toBe(false);
    expect((await studentLogin(db, { studentId: id, password: "a brand new passphrase" }, { ip: ip() }, mins(t, 1), k)).ok).toBe(true);
  });

  it("forgot password sends nothing, and says nothing, for an unknown student", async () => {
    const d = new Capture();
    await expect(forgotStart(db, { studentId: "NOBODY-HERE" }, { ip: ip() }, new Date(), { delivery: d }, k)).resolves.toBeUndefined();
    expect(d.messages).toHaveLength(0);
  });

  it("a real delivery that is not configured never leaks into the answer for forgot password", async () => {
    const { id, now } = await activated();
    const broken: Delivery = { send: async () => { throw new DeliveryNotConfigured(); } };
    await expect(forgotStart(db, { studentId: id }, { ip: ip() }, mins(now, 3), { delivery: broken }, k)).resolves.toBeUndefined();
  });

  it("writes audit rows and keeps the chain valid, with no mobile, email or code in clear", async () => {
    const { input } = await activated();
    const dump = await db.query<{ t: string }>("SELECT (changes_enc::text || coalesce(reason,'') || entity_id || coalesce(ip,'')) AS t FROM audit_events");
    expect(dump.rows.some((r) => r.t.includes("priya@example.org") || r.t.includes("9876543210") || r.t.includes(input.studentId))).toBe(false);
    const actions = (await db.query<{ action: string }>("SELECT DISTINCT action FROM audit_events")).rows.map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining(["student.otp_sent", "student.activated", "student.signup_not_matched"]));
    expect(await verifyChain(db)).toMatchObject({ ok: true });
  });
});
