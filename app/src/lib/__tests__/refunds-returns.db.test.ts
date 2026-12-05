import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { confirmDonation, recordDonation } from "../donations";
import { poolSummary, sourceBalances, verifyLedger } from "../ledger";
import { confirmPayment, recordPayment } from "../payments";
import { listRefunds, recordRefundPaid, requestRefund } from "../refunds";
import { approvePending } from "../staff-admin";
import { expectedStatementBalance, importStatement } from "../statements";
import { cancelStudentReturn, confirmStudentReturn, listStudentReturns, recordStudentReturn } from "../student-returns";
import { istDate } from "../time";
import { hasDb, k, testPool } from "./helpers";
import { readyClaim, resumeIfPaused, scanner, utr } from "./payments-helper";
import { makeStaff } from "./students-helper";
import { expectTruncateRefused } from "./truncate-helper";

describe.skipIf(!hasDb)("refunds, reversals and student returns (#69)", () => {
  const db = testPool();
  beforeEach(() => resumeIfPaused(db));
  afterAll(async () => { await resumeIfPaused(db); await db.end(); });
  const today = () => istDate(new Date());

  /** A claim paid and confirmed, so the student has money they could return. */
  async function paidClaim(amountRupees: number) {
    const c = await readyClaim(db, { amountRupees });
    const [payer, checker] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")];
    const { paymentId } = await recordPayment(db, { claimId: c.claim.id, paidBy: payer, utr: utr(), mode: "imps", paidOn: today(), amountPaise: c.due, fromAccount: "Trust SB ...4321" }, {}, new Date(), { scanner }, k);
    await confirmPayment(db, { paymentId, confirmedBy: checker }, new Date(), k);
    return { ...c, paymentId };
  }
  async function confirmedDonation(amountPaise: number) {
    const [a, b] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")];
    const d = await recordDonation(db, { recordedBy: a, donor: { name: "Kind Donor" }, amountPaise, mode: "neft", bankReference: utr(), receivedOn: today() }, new Date(), k);
    await confirmDonation(db, { id: d.id, confirmedBy: b }, new Date(), k);
    return d;
  }
  const ret = (studentPersonId: string, claimId: string, amountPaise: number, u = utr()) =>
    recordStudentReturn(db, { studentPersonId, claimId, amountPaise, mode: "upi", utr: u, paidOn: today(), reason: "spent less than approved" }, new Date(), k);

  it("a student returns money: unconfirmed until a sponsor confirms it, then back in the pool", async () => {
    const { s, claim } = await paidClaim(2000);
    const other = await paidClaim(500);
    await expect(ret(s.personId, other.claim.id, 100_00)).rejects.toMatchObject({ code: "not_found" }); // not their claim
    await expect(ret(s.personId, claim.id, 2001_00)).rejects.toMatchObject({ code: "too_much", extra: { maxPaise: 2000_00 } });
    await expect(recordStudentReturn(db, { studentPersonId: s.personId, claimId: claim.id, amountPaise: 1, mode: "upi", utr: "x", paidOn: today(), reason: "" }, new Date(), k))
      .rejects.toMatchObject({ code: "invalid" });

    const poolBefore = (await poolSummary(db)).availablePaise;
    const { id, ref } = await ret(s.personId, claim.id, 300_00);
    expect(ref).toMatch(/^RET-\d{4}-\d{4,}$/);
    expect((await poolSummary(db)).availablePaise).toBe(poolBefore); // not in the pool yet
    expect((await sourceBalances(db, "claim", claim.id)).paid_to_students).toBe(1700_00);
    await expect(ret(s.personId, claim.id, 1800_00)).rejects.toMatchObject({ code: "too_much" }); // 1,700 is what is left

    await expect(confirmStudentReturn(db, { id, confirmedBy: s.personId }, new Date(), k)).rejects.toMatchObject({ code: "same_person" });
    const sponsor = await makeStaff(db, "sponsor");
    await confirmStudentReturn(db, { id, confirmedBy: sponsor }, new Date(), k);
    expect((await poolSummary(db)).availablePaise).toBe(poolBefore + 300_00);
    expect((await listStudentReturns(db, s.personId, { studentPersonId: s.personId }))[0]).toMatchObject({ ref, status: "confirmed", confirmedVia: "person", claimRef: claim.ref });
    const told = await db.query("SELECT 1 FROM notifications WHERE person_id = $1 AND template = 'return.confirmed'", [s.personId]);
    expect(told.rows).toHaveLength(1);
    await expect(cancelStudentReturn(db, { id, cancelledBy: s.personId, studentPersonId: s.personId, reason: "oops" }, new Date(), k)).rejects.toMatchObject({ code: "not_unconfirmed" });

    // A return typed wrongly is cancelled by the student; its ledger record is undone and the UTR is free again.
    const u = utr();
    const wrong = await ret(s.personId, claim.id, 50_00, u);
    await cancelStudentReturn(db, { id: wrong.id, cancelledBy: s.personId, studentPersonId: s.personId, reason: "typed the wrong amount" }, new Date(), k);
    expect((await sourceBalances(db, "claim", claim.id)).paid_to_students).toBe(1700_00);
    await ret(s.personId, claim.id, 60_00, u);
    expect(await verifyLedger(db)).toMatchObject({ ok: true });
  });

  it("a return and a refund are matched on the bank statement", async () => {
    const { s, claim } = await paidClaim(900);
    const sponsor = await makeStaff(db, "sponsor");
    const r = await ret(s.personId, claim.id, 900_00);
    const don = await confirmedDonation(2_000_00);
    const { refundId } = await requestRefund(db, { type: "refund", donationId: don.id, amountPaise: 2_000_00, reason: "donor gave twice by mistake", requestedBy: sponsor }, new Date(), k) as { refundId: string };
    const refundUtr = utr();
    await recordRefundPaid(db, { refundId, paidBy: sponsor, utr: refundUtr, mode: "neft", paidOn: today() }, new Date(), k);

    let bal = (await expectedStatementBalance(db)).expectedBalancePaise;
    const [y, m, d] = today().split("-");
    const row = (dir: "debit" | "credit", paise: number, ref: string) => {
      bal += dir === "credit" ? paise : -paise;
      return `${d}/${m}/${y},TRANSFER,${ref},${dir === "debit" ? (paise / 100).toFixed(2) : ""},${dir === "credit" ? (paise / 100).toFixed(2) : ""},${(bal / 100).toFixed(2)}`;
    };
    const lines = [`Statement ${Math.random()}`, "Date,Narration,Chq./Ref.No.,Withdrawal Amt.,Deposit Amt.,Closing Balance"];
    lines.push(row("credit", 900_00, (await listStudentReturns(db, s.personId, { studentPersonId: s.personId }))[0]!.utr));
    // The donation's own credit arrived on an earlier statement; this one shows the refund going out.
    lines.push(row("debit", 2_000_00, refundUtr));
    const out = await importStatement(db, { file: Buffer.from(lines.join("\n")), uploadedBy: sponsor }, {}, new Date(), k);
    expect(out).toMatchObject({ matched: 2 });
    expect((await listStudentReturns(db, s.personId, { studentPersonId: s.personId })).find((x) => x.id === r.id)).toMatchObject({ status: "confirmed", confirmedVia: "statement" });
    expect((await listRefunds(db)).find((x) => x.id === refundId)).toMatchObject({ status: "paid", onStatement: true });
  });

  it("a refund at or below ₹5,000 happens at once; above it a second sponsor approves first", async () => {
    const [s1, s2] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")];
    const small = await confirmedDonation(5_000_00);
    const poolBefore = (await poolSummary(db)).availablePaise;
    const done = await requestRefund(db, { type: "refund", donationId: small.id, amountPaise: 5_000_00, reason: "donor asked for it back", requestedBy: s1 }, new Date(), k);
    expect(done).toMatchObject({ done: true, ref: expect.stringMatching(/^REF-/) });
    expect((await poolSummary(db)).availablePaise).toBe(poolBefore - 5_000_00); // set aside to pay
    await expect(requestRefund(db, { type: "refund", donationId: small.id, amountPaise: 1, reason: "again", requestedBy: s1 }, new Date(), k)).rejects.toMatchObject({ code: "too_much" });

    const big = await confirmedDonation(20_000_00);
    await expect(requestRefund(db, { type: "refund", donationId: big.id, amountPaise: 6_000_00, reason: "", requestedBy: s1 }, new Date(), k)).rejects.toMatchObject({ code: "invalid" });
    const asked = await requestRefund(db, { type: "refund", donationId: big.id, amountPaise: 6_000_00, reason: "part of a pledge cancelled", requestedBy: s1 }, new Date(), k);
    expect(asked).toMatchObject({ done: false });
    const pendingId = (asked as { pendingId: string }).pendingId;
    expect((await listRefunds(db)).filter((r) => r.donationId === big.id)).toHaveLength(0); // nothing until approved
    await expect(approvePending(db, { id: pendingId, approvedBy: s1 }, {}, new Date(), k)).rejects.toMatchObject({ code: "same_person" });
    expect(await approvePending(db, { id: pendingId, approvedBy: s2 }, {}, new Date(), k)).toEqual({ kind: "refund" });
    const refund = (await listRefunds(db)).find((r) => r.donationId === big.id)!;
    expect(refund).toMatchObject({ amountPaise: 6_000_00, status: "approved", requestedBy: s1, approvedBy: s2 });

    await expect(recordRefundPaid(db, { refundId: refund.id, paidBy: s1, utr: "!", mode: "neft", paidOn: today() }, new Date(), k)).rejects.toMatchObject({ code: "invalid" });
    await recordRefundPaid(db, { refundId: refund.id, paidBy: s1, utr: utr(), mode: "neft", paidOn: today() }, new Date(), k);
    await expect(recordRefundPaid(db, { refundId: refund.id, paidBy: s1, utr: utr(), mode: "neft", paidOn: today() }, new Date(), k)).rejects.toMatchObject({ code: "not_approved" });
    expect(await sourceBalances(db, "refund", refund.id)).toEqual({ trust_bank: -6_000_00, sponsor_funds: 6_000_00 });
    expect(await verifyLedger(db)).toMatchObject({ ok: true });
    await expect(db.query("UPDATE refunds SET amount_paise = 1 WHERE id = $1", [refund.id])).rejects.toThrow(/approved once and paid once/);
    await expectTruncateRefused(db, "refunds");
    await expectTruncateRefused(db, "student_returns");
  });

  it("a donation confirmed by mistake is reversed; one the statement shows is refunded instead", async () => {
    const s1 = await makeStaff(db, "sponsor");
    const d = await confirmedDonation(1_000_00);
    const poolBefore = (await poolSummary(db)).availablePaise;
    expect(await requestRefund(db, { type: "reversal", donationId: d.id, reason: "confirmed the wrong line; the money never came", requestedBy: s1 }, new Date(), k)).toEqual({ done: true });
    expect((await poolSummary(db)).availablePaise).toBe(poolBefore - 1_000_00);
    expect((await db.query("SELECT status, reversed_by FROM donations WHERE id = $1", [d.id])).rows[0]).toEqual({ status: "reversed", reversed_by: s1 });
    expect(await sourceBalances(db, "donation", d.id)).toEqual({});
    await expect(requestRefund(db, { type: "reversal", donationId: d.id, reason: "again", requestedBy: s1 }, new Date(), k)).rejects.toMatchObject({ code: "not_confirmed" });

    const seen = await confirmedDonation(1_000_00);
    await db.query("UPDATE donations SET statement_line_id = $2 WHERE id = $1", [seen.id, `line-${seen.id}`]);
    await expect(requestRefund(db, { type: "reversal", donationId: seen.id, reason: "not here", requestedBy: s1 }, new Date(), k)).rejects.toMatchObject({ code: "on_statement" });
    expect(await verifyLedger(db)).toMatchObject({ ok: true });
  });
});
