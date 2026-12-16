import { randomBytes } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { verifyChain } from "../audit";
import { bankCheckCard, bankChecks, bankProblems, checkBankDetails, closeFinishedBankChanges, myBankDetails, payeeFor, proofVersionId, rejectBankDetails, submitBankDetails, verifyBankChange } from "../bank";
import type { BankInput } from "../bank";
import { cardSignupStart } from "../card-signup";
import { reportChange } from "../contact";
import { cardOf, proofSignupVerify, purgeExpiredProofs } from "../fallback";
import { cardId } from "../id-card";
import type { CardCheck } from "../id-card";
import { readDocumentVersion } from "../documents";
import { destroyPersonData } from "../personal-data";
import { FakeScanner } from "../virus-scan";
import { jpeg } from "./files";
import { PASSWORD, hasDb, hours, k, testPool, uid } from "./helpers";
import { expectTruncateRefused } from "./truncate-helper";
import { Capture, freshMobile, ip, makeStaff, makeStudent } from "./students-helper";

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

  describe("a fake ID card is stopped here, before the first payment", () => {
    const FITS: CardCheck = { problems: [], flags: [], look: null };
    async function joinWithCard(card: Partial<CardCheck> = {}, file = jpeg(`front ${uid()}`)) {
      const i = { studentId: `C${uid()}`, name: "Abhi Kumaran K", passingYear: 2029, mobile: freshMobile(), email: `${uid().toLowerCase()}@example.org`, password: PASSWORD, proofType: "id_card", file, back: jpeg("back") };
      const d = new Capture(), now = new Date();
      const r = await cardSignupStart(db, i, { ip: ip() }, now, { delivery: d, scanner: new FakeScanner(), readCard: async () => ({ ...FITS, ...card }) }, k);
      if (r.status !== "otp_sent") throw new Error(r.status);
      const v = await proofSignupVerify(db, { applicationToken: r.applicationToken, code: d.code("email", i.email) }, {}, now, k);
      if (!v.ok || !v.joined) throw new Error("not joined");
      return { personId: v.personId, file, studentId: cardId(i.studentId) };
    }
    const itemOf = async (personId: string) => (await bankChecks(db, k)).find((c) => c.studentPersonId === personId)!;
    const accept = async (personId: string, note?: string) => checkBankDetails(db, { versionId: (await itemOf(personId)).versionId, sponsorPersonId: await makeStaff(db, "sponsor"), nameMatches: true, ...(note ? { note } : {}) }, new Date(), k);

    it("the sponsor sees who the student is and opens their card, audited, only while the check is waiting", async () => {
      const s = await joinWithCard(), sponsor = await makeStaff(db, "sponsor");
      await submit(s.personId, { holderName: "K ABHI KUMARAN" });
      const c = await itemOf(s.personId);
      expect(c).toMatchObject({ student: { name: "Abhi Kumaran K", studentId: s.studentId, passingYear: 2029 }, nameDiffers: false, card: { status: "clean", warnings: [] } });
      expect((await bankCheckCard(db, { versionId: c.versionId, sponsorPersonId: sponsor }, {}, k)).bytes.equals(s.file)).toBe(true);
      expect((await db.query("SELECT 1 FROM audit_events WHERE action = 'view' AND actor_person_id = $1 AND entity_id = $2", [sponsor, c.card!.applicationId])).rows).toHaveLength(1);
      await accept(s.personId);
      await expect(bankCheckCard(db, { versionId: c.versionId, sponsorPersonId: sponsor }, {}, k)).rejects.toMatchObject({ code: "not_found" });
    });
    it("an account in another name is accepted only with a reason", async () => {
      const s = await joinWithCard();
      await submit(s.personId, { holderName: "Ravi Chandran" });
      expect((await itemOf(s.personId)).nameDiffers).toBe(true);
      await expect(accept(s.personId)).rejects.toMatchObject({ code: "invalid" });
      expect((await payeeFor(db, s.personId, new Date(), k)).ok).toBe(false);
      expect(await accept(s.personId, "Father's account, confirmed by phone")).toMatchObject({ status: "verified" });
    });
    it("a card with a sign of editing is accepted only with a reason", async () => {
      const s = await joinWithCard({ flags: ["printed_roll"] });
      await submit(s.personId, { holderName: "Abhi Kumaran" });
      expect((await itemOf(s.personId)).card!.warnings).toEqual(["printed_roll"]);
      await expect(accept(s.personId)).rejects.toMatchObject({ code: "invalid" });
      expect(await accept(s.personId, "Seen in person")).toMatchObject({ status: "verified" });
    });
    it("the same picture on a second account warns on both, also when it was saved again", async () => {
      const look = randomBytes(256), near = Buffer.from(look.map((v) => Math.round(v * 0.9) + 3)); // darker, as saved by another app
      const a = await joinWithCard({ look }), other = await joinWithCard({ look: randomBytes(256) });
      expect((await cardOf(db, a.personId))!.warnings).toEqual([]);
      const b = await joinWithCard({ look: near });
      for (const p of [a, b]) expect((await cardOf(db, p.personId))!.warnings).toEqual(["same_picture"]);
      expect((await cardOf(db, other.personId))!.warnings).toEqual([]);
      await destroyPersonData(db, b.personId);
      expect((await db.query("SELECT card_look FROM fallback_applications WHERE person_id = $1", [b.personId])).rows[0].card_look).toBeNull(); // erased with them
      const c = await joinWithCard({}, jpeg("exactly the same file")), d = await joinWithCard({}, c.file);
      for (const p of [c, d]) expect((await cardOf(db, p.personId))!.warnings).toEqual(["same_picture"]);
    });
    it("the card is kept past 90 days until a bank account is verified, and a year at most", async () => {
      const day = (n: number) => hours(new Date(), 24 * n + 1);
      const s = await joinWithCard(), never = await joinWithCard();
      await purgeExpiredProofs(db, day(90), k);
      expect((await cardOf(db, s.personId))!.status).toBe("clean");
      await submit(s.personId, { holderName: "Abhi Kumaran" }); await accept(s.personId);
      await purgeExpiredProofs(db, day(89), k);
      expect((await cardOf(db, s.personId))!.status).toBe("clean");
      await purgeExpiredProofs(db, day(90), k);
      expect((await cardOf(db, s.personId))!.status).toBe("gone");
      expect((await cardOf(db, never.personId))!.status).toBe("clean");
      await purgeExpiredProofs(db, day(365), k);
      expect((await cardOf(db, never.personId))!.status).toBe("gone");
    });
    it("a student from the old list has no card, and can still be checked", async () => {
      const s = await makeStudent(db);
      await submit(s.personId);
      expect((await itemOf(s.personId)).card).toBeNull();
      expect(await accept(s.personId)).toMatchObject({ status: "verified" });
    });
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
