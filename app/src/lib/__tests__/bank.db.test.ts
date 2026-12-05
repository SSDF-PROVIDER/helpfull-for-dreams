import { afterAll, describe, expect, it } from "vitest";
import { verifyChain } from "../audit";
import { bankChecks, bankProblems, checkBankDetails, closeFinishedBankChanges, myBankDetails, payeeFor, proofVersionId, rejectBankDetails, submitBankDetails, verifyBankChange } from "../bank";
import type { BankInput } from "../bank";
import { reportChange } from "../contact";
import { readDocumentVersion } from "../documents";
import { FakeScanner } from "../virus-scan";
import { jpeg } from "./files";
import { hasDb, hours, k, testPool } from "./helpers";
import { expectTruncateRefused } from "./truncate-helper";
import { Capture, makeStaff, makeStudent } from "./students-helper";

const details = (over: Partial<BankInput> = {}): BankInput => ({ holderName: "Priya Sharma", accountNumber: "123456789012", ifsc: "SBIN0001234", upiId: "priya@okaxis", ...over });

describe("bank details input", () => {
  it("names each mistake, and accepts spaces and lower case the way people type them", () => {
    expect(bankProblems({ holderName: "P", accountNumber: "12ab", ifsc: "SBIN1001234", upiId: "nope" }).map((p) => p.split(":")[0])).toEqual(["account holder name", "account number", "IFSC", "UPI id"]);
    expect(bankProblems({ holderName: " Priya  Sharma ", accountNumber: "1234 5678 9012", ifsc: "sbin0001234" })).toEqual([]);
  });
});

describe.skipIf(!hasDb)("student bank details and sponsor verification (#60)", () => {
  const db = testPool();
  afterAll(() => db.end());
  const deps = () => ({ delivery: new Capture(), baseUrl: "https://ssdf.example", scanner: new FakeScanner() });
  const submit = (student: string, over: Partial<BankInput> = {}, now = new Date(), d = deps()) =>
    submitBankDetails(db, { studentPersonId: student, proofFile: jpeg("passbook"), ...details(over) }, {}, now, d, k);
  const versionOf = async (student: string, status: string) =>
    (await db.query<{ id: string }>("SELECT id FROM bank_account_versions WHERE student_person_id = $1 AND status = $2", [student, status])).rows[0]!.id;
  /** A student whose first account a sponsor has verified. */
  async function verifiedStudent(now = new Date()) {
    const s = await makeStudent(db);
    const sponsor = await makeStaff(db, "sponsor");
    await submit(s.personId, {}, now);
    await checkBankDetails(db, { versionId: await versionOf(s.personId, "pending_check"), sponsorPersonId: sponsor, nameMatches: true }, now, k);
    return { s, sponsor };
  }

  it("no payment before a sponsor has verified the account", async () => {
    const s = await makeStudent(db);
    expect(await payeeFor(db, s.personId, new Date(), k)).toEqual({ ok: false, reason: "no_bank_details" });
    expect(await submit(s.personId)).toEqual({ status: "pending_check" });
    expect(await payeeFor(db, s.personId, new Date(), k)).toEqual({ ok: false, reason: "not_verified" });

    const sponsor = await makeStaff(db, "sponsor");
    const item = (await bankChecks(db, k)).find((c) => c.studentPersonId === s.personId)!;
    expect(item).toMatchObject({ holderName: "Priya Sharma", accountNumber: "123456789012", ifsc: "SBIN0001234", upiId: "priya@okaxis", isChange: false, status: "pending_check" });
    // The sponsor opens the photo (audited) and adds the beneficiary, then ticks "name matches".
    const photo = await readDocumentVersion(db, { versionId: await proofVersionId(db, item.versionId), viewer: { personId: sponsor, roles: ["sponsor"] }, allowedRoles: ["sponsor"] }, {}, k);
    expect(photo.contentType).toBe("image/jpeg");
    await checkBankDetails(db, { versionId: item.versionId, sponsorPersonId: sponsor, nameMatches: true }, new Date(), k);
    expect(await payeeFor(db, s.personId, new Date(), k)).toMatchObject({ ok: true, versionId: item.versionId, accountNumber: "123456789012", last4: "9012" });
    expect(await myBankDetails(db, s.personId)).toMatchObject({ current: { last4: "9012", status: "verified" }, inProgress: null, payable: true });
    const inbox = await db.query("SELECT 1 FROM notifications WHERE person_id = $1 AND template = 'bank.verified'", [s.personId]);
    expect(inbox.rows).toHaveLength(1);
  });

  it("two forms sent at once: one is taken, the other is told a check is waiting", async () => {
    const s = await makeStudent(db);
    const results = await Promise.allSettled([submit(s.personId), submit(s.personId, { accountNumber: "555566667777" })]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.find((r) => r.status === "rejected")).toMatchObject({ reason: { code: "in_progress" } });
    expect((await db.query("SELECT 1 FROM bank_account_versions WHERE student_person_id = $1", [s.personId])).rows).toHaveLength(1);
  });

  it("the account number and name are stored only encrypted", async () => {
    const s = await makeStudent(db);
    await submit(s.personId, { accountNumber: "998877665544" });
    const raw = JSON.stringify((await db.query("SELECT * FROM bank_account_versions WHERE student_person_id = $1", [s.personId])).rows);
    expect(raw).not.toContain("998877665544");
    expect(raw).not.toContain("Priya");
    expect(raw).toContain("5544"); // last 4 only
  });

  it("a name mismatch goes to manual review; there a sponsor verifies with a note or rejects", async () => {
    const s = await makeStudent(db);
    const sponsor = await makeStaff(db, "sponsor");
    await submit(s.personId, { holderName: "P Sharma" });
    const id = await versionOf(s.personId, "pending_check");
    expect(await checkBankDetails(db, { versionId: id, sponsorPersonId: sponsor, nameMatches: false, note: "passbook says Priya S" }, new Date(), k)).toEqual({ status: "review", effectiveFrom: null });
    expect(await payeeFor(db, s.personId, new Date(), k)).toMatchObject({ ok: false, reason: "not_verified" });
    await expect(checkBankDetails(db, { versionId: id, sponsorPersonId: sponsor, nameMatches: true }, new Date(), k)).rejects.toMatchObject({ code: "invalid" });
    await rejectBankDetails(db, { versionId: id, sponsorPersonId: sponsor, reason: "The photo is of someone else's passbook" }, new Date(), k);
    expect((await myBankDetails(db, s.personId)).inProgress).toMatchObject({ status: "rejected", note: "The photo is of someone else's passbook" });
    // The student enters them again.
    await submit(s.personId);
    const again = await versionOf(s.personId, "pending_check");
    await checkBankDetails(db, { versionId: again, sponsorPersonId: sponsor, nameMatches: false }, new Date(), k);
    await checkBankDetails(db, { versionId: again, sponsorPersonId: sponsor, nameMatches: true, note: "Spoke to the student; initial on the passbook" }, new Date(), k);
    expect(await payeeFor(db, s.personId, new Date(), k)).toMatchObject({ ok: true, versionId: again });
  });

  it("a change needs the code, holds every payment while it is checked, and the new account waits 48 hours", async () => {
    const t0 = new Date();
    const { s, sponsor } = await verifiedStudent(t0);
    const old = await payeeFor(db, s.personId, t0, k);
    const d = deps();
    expect(await submit(s.personId, { accountNumber: "555566667777", ifsc: "HDFC0000123" }, t0, d)).toEqual({ status: "otp_sent" });
    expect(d.delivery.code("sms", s.mobile)).toMatch(/^\d{6}$/); // to the registered mobile
    // Until the code is entered, nothing changes: the old account is still the payee.
    expect(await payeeFor(db, s.personId, t0, k)).toEqual(old);
    await expect(verifyBankChange(db, { studentPersonId: s.personId, code: "000000" }, {}, t0, d, k)).rejects.toMatchObject({ code: "wrong_code" });
    const { applyAfter } = await verifyBankChange(db, { studentPersonId: s.personId, code: d.delivery.code("sms", s.mobile) }, {}, t0, d, k);
    expect(applyAfter.getTime() - t0.getTime()).toBe(48 * 3600_000);
    // The old mobile and email are alerted with a report link.
    expect(d.delivery.to("email", s.email).at(-1)!.body).toMatch(/bank account.*https:\/\/ssdf\.example\/report\//s);

    expect(await payeeFor(db, s.personId, t0, k)).toEqual({ ok: false, reason: "change_in_progress" });
    const item = (await bankChecks(db, k)).find((c) => c.studentPersonId === s.personId)!;
    expect(item).toMatchObject({ isChange: true, previousHolderName: "Priya Sharma", accountNumber: "555566667777" });
    const r = await checkBankDetails(db, { versionId: item.versionId, sponsorPersonId: sponsor, nameMatches: true }, hours(t0, 1), k);
    expect(r.effectiveFrom).toEqual(applyAfter);
    expect(await payeeFor(db, s.personId, hours(t0, 47), k)).toEqual({ ok: false, reason: "cooling_off", until: applyAfter });
    expect(await payeeFor(db, s.personId, hours(t0, 48), k)).toMatchObject({ ok: true, accountNumber: "555566667777", ifsc: "HDFC0000123" });
    expect(await closeFinishedBankChanges(db, hours(t0, 48))).toBeGreaterThanOrEqual(1);
    expect((await db.query("SELECT status FROM bank_account_versions WHERE student_person_id = $1 ORDER BY version", [s.personId])).rows.map((x) => x.status)).toEqual(["superseded", "verified"]);
  });

  it("'Not you? Report' cancels the change; the old account is paid again", async () => {
    const t0 = new Date();
    const { s } = await verifiedStudent(t0);
    const d = deps();
    await submit(s.personId, { accountNumber: "111122223333" }, t0, d);
    await verifyBankChange(db, { studentPersonId: s.personId, code: d.delivery.code("sms", s.mobile) }, {}, t0, d, k);
    const link = d.delivery.to("email", s.email).at(-1)!.body.match(/\/report\/(\S+)/)![1]!;
    expect(await reportChange(db, { token: link }, {}, t0, k)).toEqual({ ok: true });
    expect(await payeeFor(db, s.personId, t0, k)).toMatchObject({ ok: true, accountNumber: "123456789012" });
    expect((await bankChecks(db, k)).some((c) => c.studentPersonId === s.personId)).toBe(false);
  });

  it("one change at a time, versions are never edited or deleted, and the student cannot check their own", async () => {
    const s = await makeStudent(db);
    await submit(s.personId);
    await expect(submit(s.personId)).rejects.toMatchObject({ code: "in_progress" });
    const id = await versionOf(s.personId, "pending_check");
    await expect(db.query("UPDATE bank_account_versions SET ifsc = 'HDFC0000001' WHERE id = $1", [id])).rejects.toThrow(/never edited/);
    await expect(db.query("DELETE FROM bank_account_versions WHERE id = $1", [id])).rejects.toThrow(/never deleted/);
    await expectTruncateRefused(db, "bank_account_versions");
    await expect(checkBankDetails(db, { versionId: id, sponsorPersonId: s.personId, nameMatches: true }, new Date(), k)).rejects.toMatchObject({ code: "same_person" });
    expect(await verifyChain(db)).toMatchObject({ ok: true });
  });
});
