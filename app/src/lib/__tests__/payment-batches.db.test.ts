import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { cancelClaim, getClaim } from "../claims";
import { verifyLedger } from "../ledger";
import { batchFile, cancelBatchItem, exportBatch, listBatches } from "../payment-batches";
import { pausePayments } from "../payment-safety";
import { openForPayment, readyToPay, recordPayment } from "../payments";
import { importStatement } from "../statements";
import { istDate } from "../time";
import { hasDb, k, testPool } from "./helpers";
import { readyClaim, resumeIfPaused, scanner, utr } from "./payments-helper";
import { statementFile } from "./statement-helper";
import { makeStaff } from "./students-helper";
import { expectTruncateRefused } from "./truncate-helper";

describe.skipIf(!hasDb)("bulk payment batch export (#68)", () => {
  const db = testPool();
  beforeEach(() => resumeIfPaused(db));
  afterAll(async () => { await resumeIfPaused(db); await db.end(); });
  const status = async (id: string) => (await getClaim(db, id))!.status;
  const exp = (sponsor: string, claimIds: string[]) => exportBatch(db, { sponsorPersonId: sponsor, claimIds, mode: "neft", fromAccount: "Trust CA ...4321" }, {}, new Date(), k);

  /** A statement whose debits are the given batch lines as the bank reports them: its UTR, and our reference in the narration. */
  const statement = (lines: { paise: number; reference: string; bankUtr: string }[]) =>
    statementFile(db, lines.map((l) => ({ dir: "debit" as const, paise: l.paise, ref: l.bankUtr, narration: `NEFT DR-SBIN0001234-PRIYA-${l.reference}` })));

  it("exports the selected claims; the statement records and confirms each payment with the bank's UTR", async () => {
    const [sponsor, other] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")];
    const a = await readyClaim(db, { amountRupees: 1200 });
    const b = await readyClaim(db, { amountRupees: 800 });
    const batch = await exp(sponsor, [a.claim.id, b.claim.id]);
    expect(batch).toMatchObject({ ref: expect.stringMatching(/^BAT-\d{4}-\d{4,}$/), items: 2, totalPaise: a.due + b.due });

    // The file: one line per claim, full account numbers, a reference the bank sends back.
    const f = await batchFile(db, { batchId: batch.batchId, viewer: sponsor }, {}, k);
    const lines = f.body.trim().split("\r\n");
    expect(lines[0]).toBe("Payment Type,Beneficiary Name,Beneficiary Account Number,IFSC,Amount,Customer Reference,Narration");
    const refA = `${a.claim.ref.replace(/-/g, "")}P1`, refB = `${b.claim.ref.replace(/-/g, "")}P1`;
    expect(lines.slice(1).sort()).toEqual([
      `NEFT,Priya Sharma,${(await bankNumber(a.s.personId))},SBIN0001234,${(a.due / 100).toFixed(2)},${refA},SSDF ${a.claim.ref}`,
      `NEFT,Priya Sharma,${(await bankNumber(b.s.personId))},SBIN0001234,${(b.due / 100).toFixed(2)},${refB},SSDF ${b.claim.ref}`,
    ].sort());
    expect(f.filename).toBe(`${batch.ref}.csv`);
    const downloads = await db.query("SELECT 1 FROM audit_events WHERE action = 'batch.downloaded' AND entity_id = $1", [batch.batchId]);
    expect(downloads.rows).toHaveLength(1);

    // While it is in the batch nobody pays it by hand and the student cannot cancel it.
    expect((await readyToPay(db, other, new Date(), k)).find((i) => i.claimId === a.claim.id)).toMatchObject({ holdCode: "in_batch", hold: `In payment batch ${batch.ref}` });
    await expect(openForPayment(db, { claimId: a.claim.id, sponsorPersonId: other }, new Date(), k)).rejects.toMatchObject({ code: "in_batch" });
    await expect(recordPayment(db, { claimId: a.claim.id, paidBy: other, utr: utr(), mode: "imps", paidOn: istDate(new Date()), amountPaise: a.due, fromAccount: "Trust" }, {}, new Date(), { scanner }, k))
      .rejects.toMatchObject({ code: "in_batch" });
    await expect(cancelClaim(db, { claimId: a.claim.id, studentPersonId: a.s.personId }, new Date(), k)).rejects.toMatchObject({ code: "illegal_move" });
    await expect(exp(other, [a.claim.id])).rejects.toMatchObject({ code: "in_batch", extra: { claim: a.claim.ref } });

    // The bank paid both: the statement shows each with its UTR.
    const [utrA, utrB] = [`N${String(Date.now()).slice(-12)}1`, `N${String(Date.now()).slice(-12)}2`];
    const r = await importStatement(db, { file: await statement([{ paise: a.due, reference: refA, bankUtr: utrA }, { paise: b.due, reference: refB, bankUtr: utrB }]), uploadedBy: other }, {}, new Date(), k);
    expect(r).toMatchObject({ matched: 2, reconciliation: { ok: true } });
    const paid = (await db.query("SELECT utr, status, confirmed_via, batch_id, paid_by FROM payments WHERE claim_id = $1", [a.claim.id])).rows[0];
    expect(paid).toEqual({ utr: utrA, status: "confirmed", confirmed_via: "statement", batch_id: batch.batchId, paid_by: sponsor });
    expect(await status(a.claim.id)).toBe("settled");
    expect((await listBatches(db)).find((x) => x.id === batch.batchId)!.items.map((i) => i.status)).toEqual(["paid", "paid"]);
    const sms = await db.query("SELECT 1 FROM notifications WHERE person_id = $1 AND template = 'payment.sent'", [a.s.personId]);
    expect(sms.rows).toHaveLength(1);
    expect(await verifyLedger(db)).toMatchObject({ ok: true });
  });

  async function bankNumber(student: string) {
    const v = (await db.query<{ id: string }>("SELECT id FROM bank_account_versions WHERE student_person_id = $1 AND status = 'verified'", [student])).rows[0]!.id;
    return (await (await import("../bank")).bankVersion(db, v, k)).accountNumber;
  }

  it("finds the UTR in the narration (not the branch code); a line it cannot record stays unmatched without stopping the import", async () => {
    const [sponsor, other] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")];
    const a = await readyClaim(db, { amountRupees: 300 });
    const b = await readyClaim(db, { amountRupees: 400 });
    // b's bank UTR is already on another payment (a typo by hand, say): b cannot be recorded from the statement.
    const taken = `N${String(Date.now()).slice(-12)}9`; // shaped like a bank UTR
    const third = await readyClaim(db, { amountRupees: 200 });
    await recordPayment(db, { claimId: third.claim.id, paidBy: other, utr: taken, mode: "imps", paidOn: istDate(new Date()), amountPaise: third.due, fromAccount: "Trust" }, {}, new Date(), { scanner }, k);
    const batch = await exp(sponsor, [a.claim.id, b.claim.id]);
    const [refA, refB] = [a, b].map((c) => `${c.claim.ref.replace(/-/g, "")}P1`);
    const bankUtr = `N${String(Date.now()).slice(-12)}7`;
    const file = await statementFile(db, [
      { dir: "debit", paise: a.due, narration: `NEFT DR-SBIN0001234-${bankUtr}-PRIYA-${refA}` }, // no reference column: the UTR is in the narration
      { dir: "debit", paise: b.due, ref: taken, narration: `NEFT DR-SBIN0001234-PRIYA-${refB}` },
    ]);
    const r = await importStatement(db, { file, uploadedBy: other }, {}, new Date(), k);
    expect(r).toMatchObject({ matched: 1 });
    expect((await db.query("SELECT utr FROM payments WHERE claim_id = $1", [a.claim.id])).rows[0]).toEqual({ utr: bankUtr });
    expect(await status(b.claim.id)).toBe("ready_to_pay"); // still in the batch, the line left for a sponsor
    expect((await listBatches(db)).find((x) => x.id === batch.batchId)!.items.map((i) => i.status).sort()).toEqual(["exported", "paid"]);
    expect(r.unmatchedDebits).toBeGreaterThanOrEqual(1);
  });

  it("all or nothing: one claim that cannot be paid stops the batch and is named", async () => {
    const sponsor = await makeStaff(db, "sponsor");
    const ok = await readyClaim(db, { amountRupees: 500 });
    const unverified = await readyClaim(db, { amountRupees: 500, verify: false });
    await expect(exp(sponsor, [ok.claim.id, unverified.claim.id])).rejects.toMatchObject({ code: "payee_hold", extra: { claim: unverified.claim.ref } });
    expect((await db.query("SELECT 1 FROM payment_openings WHERE claim_id = $1", [ok.claim.id])).rows).toHaveLength(0); // nothing kept
    expect((await readyToPay(db, sponsor, new Date(), k)).find((i) => i.claimId === ok.claim.id)?.holdCode).toBeNull();

    // The same bank account several times in one batch is held like several payments to it.
    const shared = `8${String(Date.now()).slice(-11)}`;
    const same = [];
    for (let i = 0; i < 4; i++) same.push(await readyClaim(db, { amountRupees: 100, accountNumber: shared }));
    await expect(exp(sponsor, same.map((c) => c.claim.id))).rejects.toMatchObject({ code: "account_hold", extra: { claim: same[3]!.claim.ref } });

    await pausePayments(db, { sponsorPersonId: sponsor, reason: "checking the statement" }, {}, new Date(), k);
    await expect(exp(sponsor, [ok.claim.id])).rejects.toMatchObject({ code: "paused" });
  });

  it("a line the bank did not pay is cancelled and the claim can be paid again; batches are never changed", async () => {
    const sponsor = await makeStaff(db, "sponsor");
    const c = await readyClaim(db, { amountRupees: 650 });
    const batch = await exp(sponsor, [c.claim.id]);
    const item = (await listBatches(db)).find((b) => b.id === batch.batchId)!.items[0]!;
    await expect(cancelBatchItem(db, { itemId: item.id, cancelledBy: sponsor, reason: "" }, new Date(), k)).rejects.toMatchObject({ code: "invalid" });
    await cancelBatchItem(db, { itemId: item.id, cancelledBy: sponsor, reason: "rejected in net banking: beneficiary not added" }, new Date(), k);
    await expect(cancelBatchItem(db, { itemId: item.id, cancelledBy: sponsor, reason: "again" }, new Date(), k)).rejects.toMatchObject({ code: "not_exported" });
    expect((await readyToPay(db, sponsor, new Date(), k)).find((i) => i.claimId === c.claim.id)).toMatchObject({ holdCode: null, beingPaidBy: null });
    await openForPayment(db, { claimId: c.claim.id, sponsorPersonId: sponsor }, new Date(), k);

    await expect(db.query("UPDATE payment_batch_items SET amount_paise = 1 WHERE id = $1", [item.id])).rejects.toThrow(/paid or cancelled once/);
    await expect(db.query("UPDATE payment_batches SET mode = 'imps' WHERE id = $1", [batch.batchId])).rejects.toThrow(/never changed/);
    await expectTruncateRefused(db, "payment_batch_items");
    await expectTruncateRefused(db, "payment_batches");
  });
});
