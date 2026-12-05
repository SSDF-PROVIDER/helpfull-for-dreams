import { afterAll, describe, expect, it } from "vitest";
import { checkBankDetails, submitBankDetails } from "../bank";
import { getClaim } from "../claims";
import type { Actor } from "../claims";
import { fundApprovedClaim } from "../funds";
import { sourceBalances, verifyLedger } from "../ledger";
import { rupees } from "../money";
import { alertUnconfirmedPayments, confirmPayment, confirmPaymentFromStatement, findUnconfirmedByUtr, listPayments, openForPayment, readyToPay, recordPayment } from "../payments";
import type { RecordInput } from "../payments";
import { currentRuleSet } from "../settings";
import { DAY_MS, istDate } from "../time";
import { withTransaction } from "../tx";
import { FakeScanner } from "../virus-scan";
import { jpeg } from "./files";
import { hasDb, k, testPool } from "./helpers";
import { expectTruncateRefused } from "./truncate-helper";
import { approvedClaim } from "./claims-helper";
import { addToPool } from "./money-helper";
import { Capture, makeStaff, makeStudent } from "./students-helper";

describe.skipIf(!hasDb)("ready to pay, record payment and confirmation (#62, #63)", () => {
  const db = testPool();
  afterAll(() => db.end());
  const system: Actor = { kind: "system" };
  const scanner = new FakeScanner();
  const deps = () => ({ delivery: new Capture(), baseUrl: "https://ssdf.example", scanner });
  /** A student with verified bank details and a claim that is READY TO PAY (money set aside). */
  async function readyClaim(amountRupees = 1500, kind: "normal" | "emergency" | "course" = "normal", opts: { verify?: boolean } = {}) {
    const s = await makeStudent(db);
    const checker = await makeStaff(db, "sponsor");
    await submitBankDetails(db, { studentPersonId: s.personId, holderName: "Priya Sharma", accountNumber: `1${String(Date.now()).slice(-10)}`, ifsc: "SBIN0001234", proofFile: jpeg("passbook") }, {}, new Date(), deps(), k);
    if (opts.verify !== false) {
      const v = (await db.query<{ id: string }>("SELECT id FROM bank_account_versions WHERE student_person_id = $1 AND status = 'pending_check'", [s.personId])).rows[0]!.id;
      await checkBankDetails(db, { versionId: v, sponsorPersonId: checker, nameMatches: true }, new Date(), k);
    }
    await addToPool(db, rupees(amountRupees));
    const claim = await approvedClaim(db, { amountRupees, kind, student: s.personId });
    // Anything left waiting by other test files would hold this claim in the queue; fund it directly.
    await db.query("UPDATE claims SET status = 'cancelled' WHERE status = 'waiting_for_funds'").catch(() => undefined);
    expect(await withTransaction(db, (c) => fundApprovedClaim(c, { claimId: claim.id, actor: system }, new Date(), k))).toBe("ready_to_pay");
    const due = (await sourceBalances(db, "claim", claim.id)).reserved!;
    return { s, claim, due };
  }
  let n = 0;
  const utr = () => `UTR${Date.now().toString(36).toUpperCase()}${n++}`;
  const pay = (claimId: string, paidBy: string, amountPaise: number, over: Partial<RecordInput> = {}) =>
    recordPayment(db, { claimId, paidBy, utr: utr(), mode: "imps", paidOn: istDate(new Date()), amountPaise, fromAccount: "Trust SB ...4321", ...over }, {}, new Date(), { scanner }, k); // the real clock: the payee became payable just now
  const status = async (id: string) => (await getClaim(db, id))!.status;

  it("the ready-to-pay list pins Emergency first and shows the verified payee; opening marks 'being paid by'", async () => {
    const normal = await readyClaim(800);
    const emergency = await readyClaim(700, "emergency");
    const [a, b] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")];
    let list = await readyToPay(db, a, new Date(), k);
    const iE = list.findIndex((x) => x.claimId === emergency.claim.id), iN = list.findIndex((x) => x.claimId === normal.claim.id);
    expect(iE).toBeGreaterThanOrEqual(0);
    expect(iE).toBeLessThan(iN);
    expect(list[iN]).toMatchObject({ amountPaise: rupees(800), trancheNo: 1, hold: null, payee: { holderName: "Priya Sharma", ifsc: "SBIN0001234" }, beingPaidBy: null });
    expect(await openForPayment(db, { claimId: normal.claim.id, sponsorPersonId: a })).toEqual({ alreadyOpenedBy: null });
    expect(await openForPayment(db, { claimId: normal.claim.id, sponsorPersonId: b })).toEqual({ alreadyOpenedBy: a });
    list = await readyToPay(db, a, new Date(), k);
    expect(list.find((x) => x.claimId === normal.claim.id)!.beingPaidBy).toMatchObject({ personId: b, isYou: false });
  });

  it("recording moves READY TO PAY to PAID (unconfirmed), posts the ledger, stores the payee snapshot and queues the student's SMS", async () => {
    const { s, claim, due } = await readyClaim(1500);
    const sponsor = await makeStaff(db, "sponsor");
    const u = utr();
    const { paymentId, ref } = await pay(claim.id, sponsor, due, { utr: ` ${u.toLowerCase()} `, screenshot: jpeg("bank screenshot") });
    expect(ref).toMatch(/^PAY-2026-\d{4,}$/);
    expect(await status(claim.id)).toBe("paid_unconfirmed");
    expect(await sourceBalances(db, "claim", claim.id)).toEqual({ trust_bank: -due, payments_unconfirmed: due });
    const row = (await db.query("SELECT p.utr, p.screenshot_document_id, b.student_person_id, b.status FROM payments p JOIN bank_account_versions b ON b.id = p.bank_account_version_id WHERE p.id = $1", [paymentId])).rows[0];
    expect(row).toMatchObject({ utr: u, student_person_id: s.personId, status: "verified" });
    expect(row.screenshot_document_id).toBeTruthy();
    const sms = (await db.query("SELECT n.vars, d.channel FROM notifications n JOIN notification_deliveries d ON d.notification_id = n.id WHERE n.person_id = $1 AND n.template = 'payment.sent'", [s.personId])).rows;
    expect(sms.map((x) => x.channel).sort()).toEqual(["email", "sms"]);
    expect(sms[0].vars).toEqual({ amount: "1,500", claim: claim.ref, utr: u });
    expect(await verifyLedger(db)).toMatchObject({ ok: true });
  });

  it("the same UTR twice is rejected", async () => {
    const [one, two] = [await readyClaim(500), await readyClaim(500)];
    const sponsor = await makeStaff(db, "sponsor");
    const u = utr();
    await pay(one.claim.id, sponsor, one.due, { utr: u });
    await expect(pay(two.claim.id, sponsor, two.due, { utr: u })).rejects.toMatchObject({ code: "duplicate_utr" });
    expect(await status(two.claim.id)).toBe("ready_to_pay");
    expect(await findUnconfirmedByUtr(db, u.toLowerCase())).toMatchObject({ amountPaise: one.due });
  });

  it("a second payment for the same claim part is rejected, by the server and by the database", async () => {
    const { claim, due } = await readyClaim(600);
    const sponsor = await makeStaff(db, "sponsor");
    const { paymentId } = await pay(claim.id, sponsor, due);
    const docs = async () => (await db.query("SELECT 1 FROM documents WHERE subject_type = 'claim' AND subject_id = $1", [claim.id])).rows.length;
    const before = await docs();
    await expect(pay(claim.id, sponsor, due, { screenshot: jpeg("second screenshot") })).rejects.toMatchObject({ code: "not_ready", message: "This claim has already been paid" });
    expect(await docs()).toBe(before); // refused before the screenshot is stored
    await expect(db.query(
      `INSERT INTO payments (ref, claim_id, tranche_no, bank_account_version_id, amount_paise, mode, utr, paid_on, from_account, paid_by, recorded_at)
       SELECT 'PAY-X-' || gen_random_uuid(), claim_id, tranche_no, bank_account_version_id, amount_paise, mode, 'OTHER' || utr, paid_on, from_account, paid_by, now() FROM payments WHERE id = $1`, [paymentId],
    )).rejects.toThrow(/payments_one_per_part/);
    await expect(db.query("DELETE FROM payments WHERE id = $1", [paymentId])).rejects.toThrow(/never deleted/);
    await expectTruncateRefused(db, "payments");
  });

  it("two sponsors recording at once: only one succeeds", async () => {
    const { claim, due } = await readyClaim(900);
    const [a, b] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")];
    const results = await Promise.allSettled([pay(claim.id, a, due), pay(claim.id, b, due)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.find((r) => r.status === "rejected")).toMatchObject({ reason: { code: "not_ready" } });
    expect((await db.query("SELECT 1 FROM payments WHERE claim_id = $1", [claim.id])).rows).toHaveLength(1);
  });

  it("refuses a wrong amount, and pays nobody whose bank details are not verified", async () => {
    const { claim, due } = await readyClaim(1000);
    const sponsor = await makeStaff(db, "sponsor");
    await expect(pay(claim.id, sponsor, due + 100)).rejects.toMatchObject({ code: "amount_mismatch", extra: { duePaise: due } });
    const unverified = await readyClaim(1000, "normal", { verify: false });
    expect((await readyToPay(db, sponsor, new Date(), k)).find((x) => x.claimId === unverified.claim.id)).toMatchObject({ payee: null, hold: expect.stringMatching(/not verified/) });
    await expect(pay(unverified.claim.id, sponsor, unverified.due)).rejects.toMatchObject({ code: "payee_hold" });
    await expect(pay(claim.id, sponsor, due, { utr: "x" })).rejects.toMatchObject({ code: "invalid" });
  });

  it("a different person confirms: PAID, the ledger moves to paid, and a reimbursement is settled; the payer cannot confirm", async () => {
    const { claim, due } = await readyClaim(1200);
    const [payer, other] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")];
    const { paymentId } = await pay(claim.id, payer, due);
    expect((await listPayments(db, payer, { status: "unconfirmed" })).find((p) => p.id === paymentId)).toMatchObject({ canConfirm: false });
    await expect(confirmPayment(db, { paymentId, confirmedBy: payer }, new Date(), k)).rejects.toMatchObject({ code: "same_person" });
    await expect(db.query("UPDATE payments SET confirmed_by = paid_by, confirmed_via = 'person', confirmed_at = now() WHERE id = $1", [paymentId])).rejects.toThrow(/check constraint/);
    await confirmPayment(db, { paymentId, confirmedBy: other }, new Date(), k);
    expect(await status(claim.id)).toBe("settled");
    expect(await sourceBalances(db, "claim", claim.id)).toEqual({ trust_bank: -due, paid_to_students: due });
    await expect(confirmPayment(db, { paymentId, confirmedBy: other }, new Date(), k)).rejects.toMatchObject({ code: "not_unconfirmed" });
  });

  it("a matching statement line confirms; a course's first part then waits for its completion proof", async () => {
    const { claim, due } = await readyClaim(10_000, "course");
    const pct = (await currentRuleSet(db)).values.course_first_part_pct;
    expect(due).toBe(Math.floor(rupees(10_000) * pct / 100));
    const { paymentId } = await pay(claim.id, await makeStaff(db, "sponsor"), due);
    await withTransaction(db, (c) => confirmPaymentFromStatement(c, { paymentId, statementLineId: "line-7" }, new Date(), k));
    expect(await status(claim.id)).toBe("awaiting_completion_proof");
    expect((await db.query("SELECT confirmed_via, tranche_no FROM payments WHERE id = $1", [paymentId])).rows[0]).toEqual({ confirmed_via: "statement", tranche_no: 1 });
  });

  it("sponsors are told about a payment unconfirmed for more than the set days, once", async () => {
    const { claim, due } = await readyClaim(300);
    const { paymentId, ref } = await pay(claim.id, await makeStaff(db, "sponsor"), due);
    const days = (await currentRuleSet(db)).values.unconfirmed_alert_days;
    const recorded = (await db.query<{ recorded_at: Date }>("SELECT recorded_at FROM payments WHERE id = $1", [paymentId])).rows[0]!.recorded_at;
    const sponsor = await makeStaff(db, "sponsor");
    const mine = async () => (await db.query("SELECT vars FROM notifications WHERE person_id = $1 AND template = 'payment.unconfirmed' AND vars->>'ref' = $2", [sponsor, ref])).rows;
    await alertUnconfirmedPayments(db, new Date(recorded.getTime() + (days - 1) * DAY_MS));
    expect(await mine()).toHaveLength(0);
    await alertUnconfirmedPayments(db, new Date(recorded.getTime() + (days + 1) * DAY_MS));
    await alertUnconfirmedPayments(db, new Date(recorded.getTime() + (days + 2) * DAY_MS));
    expect(await mine()).toHaveLength(1);
  });
});
