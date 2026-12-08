import { afterAll, describe, expect, it } from "vitest";
import { checkBankDetails, submitBankDetails, verifyBankChange } from "../bank";
import { getClaim } from "../claims";
import { poolSummary, sourceBalances, verifyLedger } from "../ledger";
import { listReturned, recordReturn, retryReturned, retryReturnedPayments } from "../payment-returns";
import { confirmPayment, readyToPay, recordPayment } from "../payments";
import type { RecordInput } from "../payments";
import { DAY_MS, istDate } from "../time";
import { jpeg } from "./files";
import { hasDb, hours, k, testPool } from "./helpers";
import { readyClaim, scanner, utr } from "./payments-helper";
import { Capture, makeStaff } from "./students-helper";

describe.skipIf(!hasDb)("returned payments (#65)", () => {
  const db = testPool();
  afterAll(() => db.end());
  const pay = (claimId: string, paidBy: string, amountPaise: number, at = new Date(), over: Partial<RecordInput> = {}) =>
    recordPayment(db, { claimId, paidBy, utr: utr(), mode: "imps", paidOn: istDate(at), amountPaise, fromAccount: "Trust SB ...4321", ...over }, {}, at, { scanner }, k);
  const status = async (id: string) => (await getClaim(db, id))!.status;
  const returned = (paymentId: string, by: string, at = new Date(), over: { reason?: string; returnedOn?: string } = {}) =>
    recordReturn(db, { paymentId, returnedBy: by, reason: "account closed", returnedOn: istDate(at), ...over }, {}, at, k);

  it("an unconfirmed payment comes back: reversed, the money stays set aside, the student is told, the UTR is free again", async () => {
    const { s, claim, due } = await readyClaim(db, { amountRupees: 900 });
    const sponsor = await makeStaff(db, "sponsor");
    const u = utr();
    const { paymentId } = await pay(claim.id, sponsor, due, new Date(), { utr: u });
    const poolBefore = (await poolSummary(db)).availablePaise;

    await expect(returned(paymentId, sponsor, new Date(), { reason: "" })).rejects.toMatchObject({ code: "invalid" });
    await expect(returned(paymentId, sponsor, new Date(), { returnedOn: "2020-01-01" })).rejects.toMatchObject({ code: "invalid" }); // before it was paid
    expect(await returned(paymentId, sponsor)).toEqual({ claimId: claim.id });

    expect(await status(claim.id)).toBe("payment_returned");
    expect(await sourceBalances(db, "claim", claim.id)).toEqual({ trust_bank: -due, reserved: due }); // nothing left in payments_unconfirmed
    expect((await poolSummary(db)).availablePaise).toBe(poolBefore); // set aside for this claim, not back in the pool
    expect(await verifyLedger(db)).toMatchObject({ ok: true });
    const sms = await db.query("SELECT 1 FROM notifications WHERE person_id = $1 AND template = 'payment.returned'", [s.personId]);
    expect(sms.rows).toHaveLength(1);

    await expect(returned(paymentId, sponsor)).rejects.toMatchObject({ code: "not_returnable" });
    await expect(confirmPayment(db, { paymentId, confirmedBy: await makeStaff(db, "sponsor") }, new Date(), k)).rejects.toMatchObject({ code: "not_unconfirmed" });
    await expect(db.query("UPDATE payments SET status = 'confirmed', confirmed_via = 'person', confirmed_by = $2, confirmed_at = now() WHERE id = $1", [paymentId, s.personId])).rejects.toThrow(/returned payment is final/);

    // The sponsor checked with the bank: the same account can be paid again, even with the same UTR.
    await expect(retryReturned(db, { claimId: claim.id, sponsorPersonId: sponsor, note: "" }, new Date(), k)).rejects.toMatchObject({ code: "invalid" });
    await retryReturned(db, { claimId: claim.id, sponsorPersonId: sponsor, note: "bank says the account is open again" }, new Date(), k);
    expect(await status(claim.id)).toBe("ready_to_pay");
    await pay(claim.id, sponsor, due, new Date(), { utr: u });
    expect(await status(claim.id)).toBe("paid_unconfirmed");
    await expect(retryReturned(db, { claimId: claim.id, sponsorPersonId: sponsor, note: "again" }, new Date(), k)).rejects.toMatchObject({ code: "not_returned" });
  });

  it("money can come back days after the claim was settled: it is reopened, and paid again once new bank details are verified", async () => {
    const { s, claim, due } = await readyClaim(db, { amountRupees: 1100 });
    const t0 = new Date(); // after the bank details were verified
    const [payer, checker] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")];
    const { paymentId } = await pay(claim.id, payer, due, t0);
    await confirmPayment(db, { paymentId, confirmedBy: checker }, t0, k);
    expect(await status(claim.id)).toBe("settled");

    const later = new Date(t0.getTime() + 3 * DAY_MS);
    await returned(paymentId, checker, later, { reason: "wrong IFSC" });
    expect(await status(claim.id)).toBe("payment_returned");
    expect(await sourceBalances(db, "claim", claim.id)).toEqual({ trust_bank: -due, reserved: due }); // nothing counted as paid
    expect(await verifyLedger(db)).toMatchObject({ ok: true });
    expect((await listReturned(db, later, k)).find((r) => r.claimId === claim.id)).toMatchObject({ reason: "wrong IFSC", newBankDetails: "none" });

    // Nothing happens until the student sends new details, and those pass the check and their 48 hours.
    expect((await retryReturnedPayments(db, later, k)).readyAgain).toBe(0);
    const d = { delivery: new Capture(), baseUrl: "https://ssdf.example", scanner };
    await submitBankDetails(db, { studentPersonId: s.personId, holderName: "Priya Sharma", accountNumber: "777788889999", ifsc: "HDFC0000123", proofFile: jpeg("new passbook") }, {}, later, d, k);
    await verifyBankChange(db, { studentPersonId: s.personId, code: d.delivery.code("sms", s.mobile) }, {}, later, d, k);
    const version = (await db.query<{ id: string }>("SELECT id FROM bank_account_versions WHERE student_person_id = $1 AND status = 'pending_check'", [s.personId])).rows[0]!.id;
    expect((await listReturned(db, later, k)).find((r) => r.claimId === claim.id)?.newBankDetails).toBe("being_checked");
    await checkBankDetails(db, { versionId: version, sponsorPersonId: payer, nameMatches: true }, hours(later, 1), k);
    expect((await retryReturnedPayments(db, hours(later, 47), k)).readyAgain).toBe(0); // still in its 48 hours
    expect(await status(claim.id)).toBe("payment_returned");

    const ok = hours(later, 49);
    expect((await retryReturnedPayments(db, ok, k)).readyAgain).toBeGreaterThanOrEqual(1);
    expect(await status(claim.id)).toBe("ready_to_pay");
    expect((await readyToPay(db, payer, ok, k)).find((i) => i.claimId === claim.id)).toMatchObject({ amountPaise: due, trancheNo: 1, payee: { accountNumber: "777788889999" } });
    await pay(claim.id, payer, due, ok);
    expect(await status(claim.id)).toBe("paid_unconfirmed");
  });

  it("a course's first part can come back too, while it waits for the completion proof", async () => {
    // Rs 2,000 (its first part Rs 1,000): the whole suite shares one day's payment limit (Rs 1,00,000) and comes close to it.
    const { claim, due } = await readyClaim(db, { amountRupees: 2_000, kind: "course" });
    const [payer, checker] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")];
    const { paymentId } = await pay(claim.id, payer, due);
    await confirmPayment(db, { paymentId, confirmedBy: checker }, new Date(), k);
    expect(await status(claim.id)).toBe("awaiting_completion_proof");
    await returned(paymentId, checker);
    expect(await status(claim.id)).toBe("payment_returned");
    expect((await sourceBalances(db, "claim", claim.id)).reserved).toBe(due); // the first part only, set aside again
  });
});
