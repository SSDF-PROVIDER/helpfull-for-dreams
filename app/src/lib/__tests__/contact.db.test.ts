import { afterAll, describe, expect, it, vi } from "vitest";
import { verifyChain } from "../audit";
import { COOLING_OFF_MS, applyDueContactChanges, applyDueRecoveries, hasPendingContactChange, recoveryQueue, reportChange, requestContactChange, requestRecovery, reviewRecovery, verifyContactChange } from "../contact";
import { createPerson, destroyPersonData, getField, setField } from "../personal-data";
import { resolveSession } from "../sessions";
import { forgotReset, forgotStart, studentLogin } from "../student-auth";
import { hasDb, k, testPool, uid } from "./helpers";
import { Capture, PASSWORD, freshMobile, hours, ip, makeAdmin, makeStudent, mins } from "./students-helper";

const reportToken = (d: Capture, to: string) => d.to("sms", to).at(-1)!.body.match(/\/report\/([\w-]+)/)![1]!;

const freshEmail = () => `${uid().toLowerCase()}@example.org`;

describe.skipIf(!hasDb)("contact change and recovery (#22)", () => {
  const db = testPool();
  afterAll(() => db.end());

  async function startChange(s: Awaited<ReturnType<typeof makeStudent>>, field: "mobile" | "email", newValue: string, d = new Capture(), now = mins(s.now, 1)) {
    const r = await requestContactChange(db, { personId: s.personId, field, newValue }, { ip: ip() }, now, { delivery: d, baseUrl: "https://ssdf.test" }, k);
    return { r, d, now };
  }

  it("in production (no SMS, decisions register 8c) a mobile change is confirmed with a code to the current email", async () => {
    const s = await makeStudent(db);
    vi.stubEnv("SMS_PROVIDER", "real");
    try {
      const fresh = freshMobile();
      const { r, d, now } = await startChange(s, "mobile", fresh);
      expect(r).toEqual({ status: "otp_sent" });
      expect(d.messages.map((m) => [m.channel, m.to])).toEqual([["email", s.email]]);
      expect((await verifyContactChange(db, { personId: s.personId, code: d.code("email", s.email) }, {}, mins(now, 1), { delivery: d, baseUrl: "https://ssdf.test" }, k)).ok).toBe(true);
      expect(await applyDueContactChanges(db, hours(now, 49), { delivery: d }, k)).toBeGreaterThanOrEqual(1);
      expect(await getField(db, s.personId, "mobile", k)).toBe(fresh);
    } finally { vi.unstubAllEnvs(); }
  });

  it("changing a mobile number: code to the NEW number and the current email, alert to the OLD mobile and email, nothing changes for 48 hours", async () => {
    const s = await makeStudent(db);
    const fresh = freshMobile();
    const { r, d, now } = await startChange(s, "mobile", fresh);
    expect(r).toEqual({ status: "otp_sent" });
    expect(d.to("sms", fresh)).toHaveLength(1); // the code goes to the new number
    expect(d.to("sms", s.mobile)).toHaveLength(0); // the old number is not alerted yet
    expect(await getField(db, s.personId, "mobile", k)).toBe(s.mobile);

    expect((await verifyContactChange(db, { personId: s.personId, code: "000000" }, {}, now, { delivery: d, baseUrl: "https://ssdf.test" }, k)).ok).toBe(false);
    expect(d.to("sms", s.mobile)).toHaveLength(0);

    const v = await verifyContactChange(db, { personId: s.personId, code: d.code("sms", fresh) }, {}, now, { delivery: d, baseUrl: "https://ssdf.test" }, k);
    expect(v).toMatchObject({ ok: true });
    if (!v.ok) return;
    expect(v.applyAfter.getTime() - now.getTime()).toBe(COOLING_OFF_MS);
    // the OLD mobile and the OLD email are both alerted, with a "report" link
    expect(d.to("sms", s.mobile)[0]!.body).toContain("https://ssdf.test/report/");
    // the current email got the code too (with no SMS it is the only proof, decisions register 8c), then the alert
    expect(d.to("email", s.email).map((m) => m.body.includes("/report/"))).toEqual([false, true]);
    expect(await hasPendingContactChange(db, s.personId)).toBe(true);

    // not before 48 hours
    expect(await applyDueContactChanges(db, hours(now, 47.9), { delivery: d }, k)).toBe(0);
    expect(await getField(db, s.personId, "mobile", k)).toBe(s.mobile);
    // after 48 hours it applies, signs everyone out, and tells the old contacts
    expect(await applyDueContactChanges(db, hours(now, 48.01), { delivery: d }, k)).toBeGreaterThanOrEqual(1);
    expect(await getField(db, s.personId, "mobile", k)).toBe(fresh);
    expect(await resolveSession(db, s.token, hours(now, 48.02))).toBeNull();
    expect(d.to("sms", s.mobile).at(-1)!.body).toContain("was changed");
    expect(await hasPendingContactChange(db, s.personId)).toBe(false);
  });

  it("an email change works the same way (code to the new email)", async () => {
    const s = await makeStudent(db);
    const newEmail = `new-${s.id.toLowerCase()}@example.org`;
    const { d, now } = await startChange(s, "email", newEmail);
    expect(d.to("email", newEmail)).toHaveLength(1);
    await verifyContactChange(db, { personId: s.personId, code: d.code("email", newEmail) }, {}, now, { delivery: d, baseUrl: "https://ssdf.test" }, k);
    await applyDueContactChanges(db, hours(now, 49), { delivery: d }, k);
    expect(await getField(db, s.personId, "email", k)).toBe(newEmail);
  });

  it("'Not you? Report' cancels the change, signs the account out and forces a password reset", async () => {
    const s = await makeStudent(db);
    const fresh = freshMobile();
    const { d, now } = await startChange(s, "mobile", fresh);
    await verifyContactChange(db, { personId: s.personId, code: d.code("sms", fresh) }, {}, now, { delivery: d, baseUrl: "https://ssdf.test" }, k);
    expect(await reportChange(db, { token: "not-a-real-token-at-all" }, {}, now, k)).toEqual({ ok: false });
    expect(await reportChange(db, { token: reportToken(d, s.mobile) }, {}, mins(now, 30), k)).toEqual({ ok: true });

    expect(await applyDueContactChanges(db, hours(now, 49), { delivery: d }, k)).toBe(0);
    expect(await getField(db, s.personId, "mobile", k)).toBe(s.mobile);
    expect(await getField(db, s.personId, "pending_mobile", k)).toBeNull();
    expect(await resolveSession(db, s.token, mins(now, 31))).toBeNull();
    expect(await hasPendingContactChange(db, s.personId)).toBe(false);
    // cannot sign in until the password is reset through the old contacts
    expect((await studentLogin(db, { studentId: s.id, password: PASSWORD }, { ip: ip() }, mins(now, 40), k)).ok).toBe(false);
    await forgotStart(db, { studentId: s.id }, { ip: ip() }, mins(now, 41), { delivery: d }, k);
    const code = d.code("sms", s.mobile);
    expect(await forgotReset(db, { studentId: s.id, code, newPassword: "a brand new passphrase" }, {}, mins(now, 42), k)).toBe(true);
    expect((await studentLogin(db, { studentId: s.id, password: "a brand new passphrase" }, { ip: ip() }, mins(now, 43), k)).ok).toBe(true);
  });

  it("refuses a duplicate request, the same value, an invalid value and too many requests", async () => {
    const s = await makeStudent(db);
    expect((await startChange(s, "mobile", s.mobile)).r).toEqual({ status: "same_value" });
    await expect(startChange(s, "mobile", "12345")).rejects.toMatchObject({ code: "invalid_input" });
    await expect(startChange(s, "email", "not-an-email")).rejects.toMatchObject({ code: "invalid_input" });
    expect((await startChange(s, "mobile", freshMobile())).r).toEqual({ status: "otp_sent" });
    expect((await startChange(s, "mobile", freshMobile())).r).toEqual({ status: "open_request" });
  });

  it("nobody, not even the application, can edit or remove a verified mobile or email directly", async () => {
    const s = await makeStudent(db);
    await expect(setField(db, s.personId, "mobile", "9000000000", { lookup: true }, k)).rejects.toThrow(/cooling-off/);
    await expect(db.query("UPDATE personal_data SET ciphertext = ciphertext WHERE person_id = $1 AND field = 'email'", [s.personId])).rejects.toThrow(/cooling-off/);
    await expect(db.query("DELETE FROM personal_data WHERE person_id = $1 AND field = 'mobile'", [s.personId])).rejects.toThrow(/cooling-off/);
    expect(await getField(db, s.personId, "mobile", k)).toBe(s.mobile);
    // erasure is the one other path that must keep working
    await destroyPersonData(db, s.personId);
    expect((await db.query("SELECT count(*)::int AS n FROM personal_data WHERE person_id = $1", [s.personId])).rows[0].n).toBe(0);
  });

  it("lost email: an admin checks identity in person; 48 hour wait; old contacts alerted; then a new password is set with a code to the new email", async () => {
    const s = await makeStudent(db);
    const d = new Capture();
    const fresh = freshEmail();
    const now = mins(s.now, 5);
    await requestRecovery(db, { studentId: s.id, name: "sharma priya", newEmail: fresh }, { ip: ip() }, now, k);
    const queue = await recoveryQueue(db, k);
    const item = queue.find((q) => q.studentId === s.id)!;
    expect(item).toMatchObject({ name: "Priya Sharma" });
    expect(JSON.stringify(queue)).not.toContain(fresh); // admins never see contact details
    expect(JSON.stringify(queue)).not.toContain(s.email);

    const admin = await makeAdmin(db);
    await expect(reviewRecovery(db, { id: item.id, adminId: admin, decision: "approve" }, {}, now, { delivery: d, baseUrl: "https://ssdf.test" }, k)).rejects.toMatchObject({ code: "identity_not_checked" });
    await reviewRecovery(db, { id: item.id, adminId: admin, decision: "approve", identityChecked: true }, {}, now, { delivery: d, baseUrl: "https://ssdf.test" }, k);
    expect(d.to("sms", s.mobile)).toHaveLength(1); // old mobile alerted at approval
    expect(d.to("email", s.email)).toHaveLength(1);
    expect(await getField(db, s.personId, "email", k)).toBe(s.email);

    expect(await applyDueRecoveries(db, hours(now, 47), { delivery: d }, k)).toBe(0);
    expect(await applyDueRecoveries(db, hours(now, 48.1), { delivery: d }, k)).toBeGreaterThanOrEqual(1);
    expect(await getField(db, s.personId, "email", k)).toBe(fresh);
    expect(d.to("email", fresh).map((m) => m.subject)).toHaveLength(1); // "recovery complete" reaches the new email
    expect(await resolveSession(db, s.token, hours(now, 49))).toBeNull();
    expect((await studentLogin(db, { studentId: s.id, password: PASSWORD }, { ip: ip() }, hours(now, 49), k)).ok).toBe(false); // must reset first

    await forgotStart(db, { studentId: s.id }, { ip: ip() }, hours(now, 49), { delivery: d }, k);
    expect(await forgotReset(db, { studentId: s.id, code: d.code("email", fresh), newPassword: "a brand new passphrase" }, {}, hours(now, 49.1), k)).toBe(true);
    expect((await studentLogin(db, { studentId: s.id, password: "a brand new passphrase" }, { ip: ip() }, hours(now, 49.2), k)).ok).toBe(true);
    expect(await verifyChain(db)).toMatchObject({ ok: true });
  });

  it("recovery requests with a wrong name or unknown ID create nothing and say nothing", async () => {
    const s = await makeStudent(db);
    const before = (await recoveryQueue(db, k)).length;
    await requestRecovery(db, { studentId: s.id, name: "Someone Else", newEmail: freshEmail() }, { ip: ip() }, new Date(), k);
    await requestRecovery(db, { studentId: "NO-SUCH-ID", name: "Priya Sharma", newEmail: freshEmail() }, { ip: ip() }, new Date(), k);
    expect((await recoveryQueue(db, k)).length).toBe(before);
    await expect(requestRecovery(db, { studentId: s.id, name: "Priya Sharma", newEmail: "not-an-email" }, { ip: ip() }, new Date(), k)).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("a rejected recovery needs a reason and changes nothing; a reported one is cancelled", async () => {
    const s = await makeStudent(db);
    const d = new Capture();
    const fresh = freshEmail();
    const now = mins(s.now, 5);
    await requestRecovery(db, { studentId: s.id, name: "Priya Sharma", newEmail: fresh }, { ip: ip() }, now, k);
    const item = (await recoveryQueue(db, k)).find((q) => q.studentId === s.id)!;
    const admin = await makeAdmin(db);
    await expect(reviewRecovery(db, { id: item.id, adminId: admin, decision: "reject" }, {}, now, { delivery: d }, k)).rejects.toMatchObject({ code: "reason_required" });
    await reviewRecovery(db, { id: item.id, adminId: admin, decision: "reject", reason: "Could not confirm identity" }, {}, now, { delivery: d }, k);
    expect(await getField(db, s.personId, "email", k)).toBe(s.email);
    expect(await getField(db, s.personId, "recovery_email", k)).toBeNull();

    // a second request, approved, then reported by the real owner
    const t = mins(now, 10);
    await requestRecovery(db, { studentId: s.id, name: "Priya Sharma", newEmail: freshEmail() }, { ip: ip() }, t, k);
    const again = (await recoveryQueue(db, k)).find((q) => q.studentId === s.id)!;
    await reviewRecovery(db, { id: again.id, adminId: admin, decision: "approve", identityChecked: true }, {}, t, { delivery: d, baseUrl: "https://ssdf.test" }, k);
    expect(await reportChange(db, { token: reportToken(d, s.mobile) }, {}, mins(t, 5), k)).toEqual({ ok: true });
    expect(await applyDueRecoveries(db, hours(t, 49), { delivery: d }, k)).toBe(0);
    expect(await getField(db, s.personId, "email", k)).toBe(s.email);
  });

  it("a contact change is audited with encrypted values and no number or email appears in clear", async () => {
    const s = await makeStudent(db);
    const fresh = freshMobile();
    const { d, now } = await startChange(s, "mobile", fresh);
    await verifyContactChange(db, { personId: s.personId, code: d.code("sms", fresh) }, {}, now, { delivery: d, baseUrl: "https://ssdf.test" }, k);
    await applyDueContactChanges(db, hours(now, 49), { delivery: d }, k);
    const row = await db.query("SELECT field_names, changes_enc::text AS enc FROM audit_events WHERE action = 'contact.changed' AND subject_person_id = $1", [s.personId]);
    expect(row.rows[0].field_names).toEqual(["mobile"]);
    expect(row.rows[0].enc).not.toContain(fresh);
    expect(row.rows[0].enc).not.toContain(s.mobile);
    expect(await verifyChain(db)).toMatchObject({ ok: true });
  });

  it("a person created for another purpose is unaffected by the contact rules", async () => {
    const p = await createPerson(db, k);
    await setField(db, p, "mobile", "9111111111", { lookup: true }, k); // first-time set is allowed
    await expect(setField(db, p, "mobile", "9222222222", { lookup: true }, k)).rejects.toThrow(/cooling-off/);
  });
});
