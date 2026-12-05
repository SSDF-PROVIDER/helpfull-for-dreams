import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { getClaim } from "../claims";
import { recordDonation } from "../donations";
import { verifyLedger } from "../ledger";
import { currentPause, requestResume } from "../payment-safety";
import { confirmPayment, recordPayment } from "../payments";
import { approvePending } from "../staff-admin";
import { correctPaymentUtr, expectedStatementBalance, importStatement, markBankLine, statementOverview } from "../statements";
import { istDate } from "../time";
import { hasDb, k, testPool } from "./helpers";
import { readyClaim, resumeIfPaused, scanner, utr } from "./payments-helper";
import { makeStaff } from "./students-helper";
import { expectTruncateRefused } from "./truncate-helper";

type Row = { dir: "debit" | "credit"; paise: number; ref?: string; narration?: string; date?: string };

describe.skipIf(!hasDb)("bank statement import and matching (#64)", () => {
  const db = testPool();
  beforeEach(() => resumeIfPaused(db)); // each test starts with payments running
  afterAll(async () => { await resumeIfPaused(db); await db.end(); });

  const today = () => istDate(new Date());
  const rs = (p: number) => (p / 100).toFixed(2);
  /** A net-banking CSV that starts from `opening` (by default what the app expects now, plus any accepted difference). */
  async function csv(rows: Row[], opening?: number): Promise<Buffer> {
    let bal = opening ?? (await expectedStatementBalance(db)).expectedBalancePaise + await accepted();
    const lines = [`Statement ${Math.random()}`, "Date,Narration,Chq./Ref.No.,Withdrawal Amt.,Deposit Amt.,Closing Balance"];
    for (const r of rows) {
      bal += r.dir === "credit" ? r.paise : -r.paise;
      const [y, m, d] = (r.date ?? today()).split("-");
      lines.push(`${d}/${m}/${y},"${r.narration ?? "TRANSFER"}",${r.ref ?? ""},${r.dir === "debit" ? rs(r.paise) : ""},${r.dir === "credit" ? rs(r.paise) : ""},${rs(bal)}`);
    }
    return Buffer.from(`${lines.join("\n")}\n`); // the first line makes each file new to the importer
  }
  const accepted = async () => Number((await db.query("SELECT accepted_difference_paise AS a FROM bank_statement_imports ORDER BY period_to DESC, uploaded_at DESC LIMIT 1")).rows[0]?.a ?? 0);
  const unmatched = async () => {
    const o = await statementOverview(db);
    return { debit: o.unmatchedDebits.length, credit: o.unmatchedCredits.length };
  };
  const pay = async (amountRupees: number, payer: string, u = utr()) => {
    const c = await readyClaim(db, { amountRupees });
    const { paymentId } = await recordPayment(db, { claimId: c.claim.id, paidBy: payer, utr: u, mode: "imps", paidOn: today(), amountPaise: c.due, fromAccount: "Trust SB ...4321" }, {}, new Date(), { scanner }, k);
    return { ...c, paymentId, utr: u };
  };
  const payment = async (id: string) => (await db.query("SELECT status, confirmed_via, statement_line_id, return_statement_line_id FROM payments WHERE id = $1", [id])).rows[0];

  it("matches payments and donations by reference and amount; the statement then agrees with the ledger", async () => {
    const [payer, sponsor] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")];
    const p1 = await pay(1200, payer);
    const p2 = await pay(800, payer); // confirmed by a person before the statement comes
    await confirmPayment(db, { paymentId: p2.paymentId, confirmedBy: sponsor }, new Date(), k);
    const donRef = utr();
    const don = await recordDonation(db, { recordedBy: sponsor, donor: { name: "A Donor" }, amountPaise: 30_000_00, mode: "neft", bankReference: donRef, receivedOn: today() }, new Date(), k);

    const [acc0, left0] = [await accepted(), await unmatched()];
    const file = await csv([
      { dir: "credit", paise: 30_000_00, narration: `NEFT CR-SBIN0001-A DONOR-${donRef}` }, // the reference is only in the narration
      { dir: "debit", paise: p1.due, ref: p1.utr.toLowerCase(), narration: "IMPS P2A" },
      { dir: "debit", paise: p2.due, ref: p2.utr },
      { dir: "debit", paise: p1.due + 1, ref: utr(), narration: "IMPS P2A UNKNOWN" }, // money left, nothing recorded
    ]);
    const r = await importStatement(db, { file, uploadedBy: sponsor }, {}, new Date(), k);
    expect(r).toMatchObject({ linesTotal: 4, linesNew: 4, matched: 3, unmatchedDebits: left0.debit + 1, unmatchedCredits: left0.credit });
    expect(await payment(p1.paymentId)).toMatchObject({ status: "confirmed", confirmed_via: "statement" });
    expect((await getClaim(db, p1.claim.id))!.status).toBe("settled");
    expect((await payment(p2.paymentId)).statement_line_id).not.toBeNull();
    expect((await db.query("SELECT status, confirmed_via FROM donations WHERE id = $1", [don.id])).rows[0]).toEqual({ status: "confirmed", confirmed_via: "statement" });

    // The unknown debit: a difference, so payments pause and every sponsor is told.
    expect(r.reconciliation).toMatchObject({ differencePaise: acc0 - (p1.due + 1), acceptedDifferencePaise: acc0, ok: false });
    expect(await currentPause(db)).toMatchObject({ kind: "reconciliation" });
    const told = await db.query("SELECT 1 FROM notifications WHERE template = 'statement.unmatched_debit' AND person_id = $1", [payer]);
    expect(told.rows).toHaveLength(1);
    expect(await verifyLedger(db)).toMatchObject({ ok: true });

    // The same file again is refused; an overlapping file adds only its new lines.
    await expect(importStatement(db, { file, uploadedBy: sponsor }, {}, new Date(), k)).rejects.toMatchObject({ code: "duplicate_file" });
    await expect(importStatement(db, { file: Buffer.from("Date,Amount\n01/12/26,5"), uploadedBy: sponsor }, {}, new Date(), k)).rejects.toMatchObject({ code: "invalid", extra: { problems: [expect.stringMatching(/no header row/)] } });

    // Two sponsors look into it and sign the difference off: payments resume, and that difference is accepted.
    const id = await requestResume(db, { sponsorPersonId: payer, reason: "a cheque paid outside the app, recorded on paper" }, new Date(), k);
    await expect(approvePending(db, { id, approvedBy: payer }, {}, new Date(), k)).rejects.toMatchObject({ code: "same_person" });
    expect(await approvePending(db, { id, approvedBy: sponsor }, {}, new Date(), k)).toEqual({ kind: "reconciliation.signoff" });
    expect(await currentPause(db)).toBeNull();
    expect((await statementOverview(db)).reconciliation).toMatchObject({ differencePaise: acc0 - (p1.due + 1), acceptedDifferencePaise: acc0 - (p1.due + 1), ok: true });
  });

  it("a typo'd UTR is corrected by the payer and then matches; bank charges and interest enter the ledger", async () => {
    const [payer, other] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")];
    const p = await pay(650, payer);
    const real = utr();
    const left0 = await unmatched();
    const r = await importStatement(db, { file: await csv([
      { dir: "debit", paise: p.due, ref: real },
      { dir: "debit", paise: 17_70, narration: "SMS CHARGES" },
      { dir: "credit", paise: 3_21, narration: "INT.PD" },
      { dir: "credit", paise: 5_000_00, narration: "UPI-SOMEONE-NOREF" },
    ]), uploadedBy: other }, {}, new Date(), k);
    expect(r).toMatchObject({ matched: 0, unmatchedCredits: left0.credit + 2, reconciliation: { ok: false } });
    expect(await currentPause(db)).not.toBeNull();

    await expect(correctPaymentUtr(db, { paymentId: p.paymentId, correctedBy: other, utr: real, reason: "typo" }, new Date(), k)).rejects.toMatchObject({ code: "not_yours" });
    await expect(correctPaymentUtr(db, { paymentId: p.paymentId, correctedBy: payer, utr: "x!", reason: "typo" }, new Date(), k)).rejects.toMatchObject({ code: "invalid" });
    const fixed = await correctPaymentUtr(db, { paymentId: p.paymentId, correctedBy: payer, utr: real, reason: "typed two digits the wrong way round" }, new Date(), k);
    expect(fixed.matched).toBe(1);
    expect(await payment(p.paymentId)).toMatchObject({ status: "confirmed", confirmed_via: "statement" });
    const audit = await db.query("SELECT 1 FROM audit_events WHERE action = 'payment.utr_corrected' AND entity_id = $1", [p.paymentId]);
    expect(audit.rows).toHaveLength(1);

    const lines = (await statementOverview(db));
    expect(lines.unmatchedCredits.map((l) => l.amountPaise)).toEqual(expect.arrayContaining([3_21, 5_000_00]));
    const charge = lines.unmatchedDebits.find((l) => l.amountPaise === 17_70)!;
    const interest = lines.unmatchedCredits.find((l) => l.amountPaise === 3_21)!;
    await expect(markBankLine(db, { lineId: charge.id, markedBy: other, as: "interest", note: "interest" }, new Date(), k)).rejects.toMatchObject({ code: "wrong_direction" });
    await markBankLine(db, { lineId: interest.id, markedBy: other, as: "interest", note: "savings interest" }, new Date(), k);
    const after = await markBankLine(db, { lineId: charge.id, markedBy: other, as: "bank_charge", note: "SMS alert charges" }, new Date(), k);
    expect(after.reconciliation).toMatchObject({ ok: true }); // the other credit is "record this donation", not a difference
    await expect(markBankLine(db, { lineId: charge.id, markedBy: other, as: "bank_charge", note: "again" }, new Date(), k)).rejects.toMatchObject({ code: "already_matched" });
    expect(await verifyLedger(db)).toMatchObject({ ok: true });
    await resumeIfPaused(db); // the pause stays until two sponsors resume, even once it agrees
  });

  it("money coming back with a payment's UTR marks the payment returned", async () => {
    const [payer, checker] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")];
    const p = await pay(950, payer);
    await confirmPayment(db, { paymentId: p.paymentId, confirmedBy: checker }, new Date(), k);
    const r = await importStatement(db, { file: await csv([
      { dir: "debit", paise: p.due, ref: p.utr },
      { dir: "credit", paise: p.due, narration: `NEFT RETURN ${p.utr} ACCOUNT CLOSED` },
    ]), uploadedBy: checker }, {}, new Date(), k);
    expect(r).toMatchObject({ matched: 2, reconciliation: { ok: true } });
    expect((await payment(p.paymentId))).toMatchObject({ status: "returned" });
    expect((await payment(p.paymentId)).return_statement_line_id).not.toBeNull();
    expect((await getClaim(db, p.claim.id))!.status).toBe("payment_returned");
    expect(await verifyLedger(db)).toMatchObject({ ok: true });
  });

  it("a donation recorded after its line was imported matches when it is recorded; statements are never changed", async () => {
    const sponsor = await makeStaff(db, "sponsor");
    const ref = utr();
    await importStatement(db, { file: await csv([{ dir: "credit", paise: 1_000_00, ref }]), uploadedBy: sponsor }, {}, new Date(), k);
    const { settleStatements } = await import("../statements");
    const don = await recordDonation(db, { recordedBy: sponsor, donor: { name: "Late Donor" }, amountPaise: 1_000_00, mode: "upi", bankReference: ref, receivedOn: today() }, new Date(), k);
    expect((await settleStatements(db, new Date(), k)).matched).toBe(1);
    expect((await db.query("SELECT status FROM donations WHERE id = $1", [don.id])).rows[0]).toEqual({ status: "confirmed" });

    const line = (await db.query<{ id: string }>("SELECT id FROM bank_statement_lines WHERE matched_id = $1", [don.id])).rows[0]!.id;
    await expect(db.query("UPDATE bank_statement_lines SET amount_paise = 1 WHERE id = $1", [line])).rejects.toThrow(/matched once/);
    await expect(db.query("DELETE FROM bank_statement_lines WHERE id = $1", [line])).rejects.toThrow(/never deleted/);
    await expectTruncateRefused(db, "bank_statement_lines");
    await expectTruncateRefused(db, "bank_statement_imports");
    expect(await currentPause(db)).toBeNull();
  });
});
