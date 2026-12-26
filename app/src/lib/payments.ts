import type { Pool } from "pg";
import { appendAudit } from "./audit";
import { soleHolder } from "./two-person";
import { startBillClock } from "./bills";
import { payeeFor } from "./bank";
import type { Payee } from "./bank";
import { getClaim, transition } from "./claims";
import type { Claim } from "./claims";
import { getKeys } from "./crypto";
import type { Keys } from "./crypto";
import type { Db } from "./db-types";
import { uploadDocument } from "./documents";
import { DomainError } from "./domain-error";
import { inPaymentOrder } from "./funds";
import { afterPartPaid, payNowFor, planOf } from "./instalments";
import { move } from "./ledger";
import { ADVISORY_LOCKS } from "./locks";
import { TRANSFER_MODES, rupeesText } from "./money";
import type { TransferMode } from "./money";
import { notify, notifyRole } from "./notifications";
import { afterRecorded, afterRefusal, assertGateOpen, paymentGate, payeeIndex, releaseAccountHold } from "./payment-safety";
import type { Gate } from "./payment-safety";
import { auditCtx } from "./request-context";
import type { RequestCtx } from "./request-context";
import { uniqueViolation } from "./pg-errors";
import { nextReference } from "./references";
import { currentRuleSet } from "./settings";
import { DAY_MS, pastDateProblem } from "./time";
import { withTransaction } from "./tx";
import type { Scanner } from "./virus-scan";

/**
 * Manual payments (issues #62 and #63, plan v0 sections 6 and 20). The app never moves money: a sponsor pays in
 * net banking and records it here.
 *
 * - Ready to pay: claims whose money is set aside, Emergency first, with the payee from the student's verified bank
 *   details (payeeFor) and a "being paid by" marker once a sponsor opens one.
 * - Record payment: UTR, mode, date, amount, from-account, optional screenshot. In ONE locked step the claim goes
 *   READY TO PAY → PAID (unconfirmed), the payment row is written (one per claim part; a UTR only once) and the
 *   ledger moves reserved → payments_unconfirmed. Two sponsors recording at once: one succeeds. The student's SMS is
 *   queued in the same transaction, so it is sent only after the commit.
 * - Confirm: a DIFFERENT person, or a matching bank-statement line (#64), moves it to PAID; the ledger moves
 *   payments_unconfirmed → paid_to_students; a reimbursement is then settled and a course goes on to its proof.
 *   Payments unconfirmed for more than 3 days are reported to sponsors daily.
 */

export class PaymentError extends DomainError {
  constructor(
    code: "invalid" | "not_found" | "not_ready" | "payee_hold" | "amount_mismatch" | "duplicate_utr" | "already_paid" | "not_unconfirmed" | "same_person" | "not_returnable" | "not_returned" | "in_batch",
    message: string, extra: Record<string, unknown> = {},
  ) {
    super(code, message, { invalid: 400, not_found: 404, not_ready: 409, payee_hold: 409, amount_mismatch: 400, duplicate_utr: 409, already_paid: 409, not_unconfirmed: 409, same_person: 403, not_returnable: 409, not_returned: 409, in_batch: 409 }[code], extra);
  }
}

export const normaliseUtr = (s: string) => s.replace(/\s+/g, "").toUpperCase();
/** A UTR as the bank shows it, or what is wrong with it. */
export const utrProblem = (utr: string | null | undefined): string | null =>
  /^[A-Z0-9]{6,30}$/.test(normaliseUtr(utr ?? "")) ? null : "UTR: 6 to 30 letters and digits, as shown by the bank";
const HOLD_WORDS: Record<Exclude<Payee, { ok: true }>["reason"], string> = {
  no_bank_details: "The student has not entered bank details",
  not_verified: "The student's bank details are not verified yet",
  change_in_progress: "The student is changing bank details; payments wait until a sponsor checks the new ones",
  cooling_off: "The new bank details are in their 48 hour waiting time",
};

/** Which part of the claim is paid next: 1, except for a course (2 after its first part, or the next institute date). */
export async function trancheFor(db: Db, c: Claim): Promise<number> {
  if (c.claimType !== "staged") return 1;
  const r = await db.query<{ n: number | null }>("SELECT max(tranche_no) AS n FROM payments WHERE claim_id = $1 AND status <> 'returned'", [c.id]);
  return (r.rows[0]?.n ?? 0) + 1;
}


export interface ReadyItem {
  claimId: string; ref: string; emergency: boolean; studentPersonId: string; amountPaise: number; trancheNo: number;
  /** For a course on institute dates: how many parts it has and the institute's date for this one. */
  plan: { count: number; dueOn: string } | null;
  payee: { holderName: string; accountNumber: string; ifsc: string; upiId: string | null; last4: string } | null;
  /** Why it cannot be paid now (bank details, the pause, the same-account hold, today's limit), or null. */
  hold: string | null;
  holdCode: "payee" | "in_batch" | Gate["code"] | null;
  beingPaidBy: { personId: string; openedAt: Date; isYou: boolean } | null;
}

/** The ready-to-pay list: Emergency pinned to the top, then oldest approval. */
export async function readyToPay(db: Db, viewer: string, now = new Date(), keys: Keys = getKeys()): Promise<ReadyItem[]> {
  const opened = new Map((await db.query<{ claim_id: string; opened_by: string; opened_at: Date }>("SELECT claim_id, opened_by, opened_at FROM payment_openings")).rows.map((o) => [o.claim_id, o]));
  const out: ReadyItem[] = [];
  for (const w of await inPaymentOrder(db, "ready_to_pay")) {
    const o = opened.get(w.id);
    const r = { id: w.id, emergency: w.emergency, opened_by: o?.opened_by ?? null, opened_at: o?.opened_at ?? null };
    const c = (await getClaim(db, r.id))!;
    const payee = await payeeFor(db, c.studentPersonId, now, keys);
    const amountPaise = await payNowFor(db, c.id);
    const plan = await planOf(db, c.id);
    const batch = await openBatchOf(db, c.id);
    const gate = payee.ok && !batch ? await paymentGate(db, { claimId: c.id, payeeIndex: payeeIndex(payee, keys), amountPaise }, now) : null;
    out.push({
      claimId: c.id, ref: c.ref, emergency: r.emergency, studentPersonId: c.studentPersonId, amountPaise, trancheNo: await trancheFor(db, c),
      plan: plan?.next ? { count: plan.parts.length, dueOn: plan.next.dueOn } : null,
      payee: payee.ok ? { holderName: payee.holderName, accountNumber: payee.accountNumber, ifsc: payee.ifsc, upiId: payee.upiId, last4: payee.last4 } : null,
      hold: batch ? `In payment batch ${batch}` : payee.ok ? gate?.message ?? null : HOLD_WORDS[payee.reason],
      holdCode: batch ? "in_batch" : payee.ok ? gate?.code ?? null : "payee",
      beingPaidBy: r.opened_by ? { personId: r.opened_by, openedAt: r.opened_at!, isYou: r.opened_by === viewer } : null,
    });
  }
  return out;
}

/** The open bank batch (#68) a claim is in, if any: it is being paid through the bank's bulk upload. */
export async function openBatchOf(db: Db, claimId: string): Promise<string | null> {
  const r = (await db.query<{ ref: string }>(
    "SELECT b.ref FROM payment_batch_items i JOIN payment_batches b ON b.id = i.batch_id WHERE i.claim_id = $1 AND i.status = 'exported'", [claimId],
  )).rows[0];
  return r?.ref ?? null;
}
const inBatch = (ref: string) => new PaymentError("in_batch", `This claim is in payment batch ${ref}: it is paid through the bank file, not by hand`, { batch: ref });

/** The verified payee, or the reason there is none. */
export async function payeeOrThrow(db: Db, studentPersonId: string, now: Date, keys: Keys) {
  const payee = await payeeFor(db, studentPersonId, now, keys);
  if (!payee.ok) throw new PaymentError("payee_hold", HOLD_WORDS[payee.reason], { reason: payee.reason, until: payee.until ?? null });
  return payee;
}

/** Refusals for today's limit alert the sponsors; the alert is written after the refused transaction rolled back. */
async function alertingRefusal<T>(pool: Pool, now: Date, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    await afterRefusal(pool, e, now);
    throw e;
  }
}

/**
 * A sponsor presses Pay, before paying in net banking: this is where the pause, the same-account hold and the daily
 * limit stop a payment. Others then see "being paid by". Returns who had it open before, if someone else.
 */
export async function openForPayment(pool: Pool, p: { claimId: string; sponsorPersonId: string }, now = new Date(), keys: Keys = getKeys()): Promise<{ alreadyOpenedBy: string | null }> {
  return alertingRefusal(pool, now, () => withTransaction(pool, async (db) => {
    await db.query("SELECT pg_advisory_xact_lock($1)", [ADVISORY_LOCKS.payments]);
    const c = await getClaim(db, p.claimId);
    if (!c || c.status !== "ready_to_pay") throw new PaymentError("not_ready", "This claim is not waiting to be paid");
    const batch = await openBatchOf(db, c.id);
    if (batch) throw inBatch(batch);
    const payee = await payeeOrThrow(db, c.studentPersonId, now, keys);
    assertGateOpen(await paymentGate(db, { claimId: c.id, payeeIndex: payeeIndex(payee, keys), amountPaise: await payNowFor(db, c.id) }, now));
    const before = (await db.query<{ opened_by: string }>("SELECT opened_by FROM payment_openings WHERE claim_id = $1 FOR UPDATE", [p.claimId])).rows[0];
    await db.query(
      "INSERT INTO payment_openings (claim_id, opened_by, opened_at) VALUES ($1,$2,$3) ON CONFLICT (claim_id) DO UPDATE SET opened_by = EXCLUDED.opened_by, opened_at = EXCLUDED.opened_at",
      [p.claimId, p.sponsorPersonId, now],
    );
    return { alreadyOpenedBy: before && before.opened_by !== p.sponsorPersonId ? before.opened_by : null };
  }));
}

/** A sponsor has reviewed a same-account hold for this claim: it may be paid to that account. */
export async function reviewAccountHold(pool: Pool, p: { claimId: string; sponsorPersonId: string; note: string }, now = new Date(), keys: Keys = getKeys()): Promise<void> {
  await withTransaction(pool, async (db) => {
    const c = await getClaim(db, p.claimId);
    if (!c || c.status !== "ready_to_pay") throw new PaymentError("not_ready", "This claim is not waiting to be paid");
    const payee = await payeeOrThrow(db, c.studentPersonId, now, keys);
    await releaseAccountHold(db, { claimId: c.id, payeeIndex: payeeIndex(payee, keys), sponsorPersonId: p.sponsorPersonId, note: p.note }, now, keys);
  });
}

export interface RecordInput {
  claimId: string; paidBy: string; utr: string; mode: TransferMode; paidOn: string; amountPaise: number; fromAccount: string;
  screenshot?: Buffer | null;
}

export function paymentProblems(p: Omit<RecordInput, "claimId" | "paidBy">, now = new Date()): string[] {
  const problems: string[] = [];
  const utr = utrProblem(p.utr);
  if (utr) problems.push(utr);
  if (!TRANSFER_MODES.includes(p.mode)) problems.push(`mode: one of ${TRANSFER_MODES.join(", ")}`);
  const date = pastDateProblem("date paid", p.paidOn, now);
  if (date) problems.push(date);
  if (!Number.isSafeInteger(p.amountPaise) || p.amountPaise <= 0) problems.push("amount: a positive amount in paise");
  const from = p.fromAccount?.trim() ?? "";
  if (from.length < 2 || from.length > 60) problems.push("from account: which of the fund's accounts it was paid from");
  return problems;
}

const notReady = (status: string) => new PaymentError("not_ready", status === "paid_unconfirmed" || status === "paid" ? "This claim has already been paid" : "This claim is not ready to pay");

/** Records a payment the sponsor has made. One locked step; see the module comment. */
export async function recordPayment(
  pool: Pool, p: RecordInput, ctx: RequestCtx = {}, now = new Date(), deps: { scanner?: Scanner } = {}, keys: Keys = getKeys(),
): Promise<{ paymentId: string; ref: string }> {
  const problems = paymentProblems(p, now);
  if (problems.length > 0) throw new PaymentError("invalid", "The payment has mistakes", { problems });
  const utr = normaliseUtr(p.utr);
  const before = await getClaim(pool, p.claimId);
  if (!before) throw new PaymentError("not_found", "Unknown claim");
  if (before.status !== "ready_to_pay") throw notReady(before.status); // before the screenshot is stored, so a refused payment leaves no file
  // The screenshot is checked and scanned before the payment's transaction (it is encrypted under the student's key).
  const shot = p.screenshot
    ? await uploadDocument(pool, { ownerPersonId: before.studentPersonId, uploadedBy: p.paidBy, file: p.screenshot, kind: "payment_proof", subjectType: "claim", subjectId: before.id }, ctx, now, deps, keys)
    : null;

  return alertingRefusal(pool, now, () => withTransaction(pool, async (db) => {
    await db.query("SELECT pg_advisory_xact_lock($1)", [ADVISORY_LOCKS.payments]);
    const c = (await getClaim(db, p.claimId, { lock: true }))!; // two sponsors at once: the second waits here, then finds it paid
    if (c.status !== "ready_to_pay") throw notReady(c.status);
    const batch = await openBatchOf(db, c.id);
    if (batch) throw inBatch(batch);
    const payee = await payeeOrThrow(db, c.studentPersonId, now, keys);
    const due = await payNowFor(db, c.id);
    if (p.amountPaise !== due) throw new PaymentError("amount_mismatch", `The amount to pay is Rs ${rupeesText(due)}`, { duePaise: due });
    const index = payeeIndex(payee, keys);
    // Pressing Pay checked the pause and limits before the money left. A payment recorded without that is checked now.
    const opened = (await db.query<{ opened_by: string }>("SELECT opened_by FROM payment_openings WHERE claim_id = $1", [c.id])).rows[0];
    if (opened?.opened_by !== p.paidBy) assertGateOpen(await paymentGate(db, { claimId: c.id, payeeIndex: index, amountPaise: due }, now));
    return insertPayment(db, c, {
      payeeVersionId: payee.versionId, payeeIndex: index, amountPaise: due, mode: p.mode, utr, paidOn: p.paidOn, fromAccount: p.fromAccount.trim(),
      screenshotDocumentId: shot?.documentId ?? null, paidBy: p.paidBy, batchId: null,
    }, ctx, now, keys);
  }));
}

/**
 * Stores a payment for a READY TO PAY claim in the caller's locked transaction: the payment row, the ledger move, the
 * status change, the audit entry and the student's SMS. Recording by hand and a bank batch line (#68) both end here.
 */
export async function insertPayment(
  db: Db, c: Claim,
  p: { payeeVersionId: string; payeeIndex: string; amountPaise: number; mode: TransferMode; utr: string; paidOn: string; fromAccount: string; screenshotDocumentId: string | null; paidBy: string; batchId: string | null },
  ctx: RequestCtx, now: Date, keys: Keys,
): Promise<{ paymentId: string; ref: string }> {
  const { utr } = p;
  const due = p.amountPaise;
  const tranche = await trancheFor(db, c);
  const ref = await nextReference(db, "payment", now);
  let paymentId: string;
  try {
    paymentId = (await db.query<{ id: string }>(
      `INSERT INTO payments (ref, claim_id, tranche_no, bank_account_version_id, payee_index, amount_paise, mode, utr, paid_on, from_account, screenshot_document_id, paid_by, recorded_at, batch_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING id`,
      [ref, c.id, tranche, p.payeeVersionId, p.payeeIndex, due, p.mode, utr, p.paidOn, p.fromAccount, p.screenshotDocumentId, p.paidBy, now, p.batchId],
    )).rows[0]!.id;
  } catch (e) {
    if (uniqueViolation(e) === "payments_utr") throw new PaymentError("duplicate_utr", "This UTR is already recorded for another payment");
    if (uniqueViolation(e) === "payments_one_per_part") throw new PaymentError("already_paid", "This part of the claim has already been paid");
    throw e;
  }
  await move(db, { kind: "payment.record", ref, sourceType: "claim", sourceId: c.id, createdBy: p.paidBy, from: "reserved", to: "payments_unconfirmed", amountPaise: due, memo: `UTR ${utr}` }, now);
  // A sponsor, or a volunteer (requirements v1.1) who only pays: the history says which.
  const role = (await db.query("SELECT 1 FROM users WHERE person_id = $1 AND role = 'sponsor' AND status = 'active'", [p.paidBy])).rows.length > 0 ? "sponsor" as const : "volunteer" as const;
  await transition(db, { claimId: c.id, to: "paid_unconfirmed", actor: { kind: "staff", personId: p.paidBy, role }, reason: `${ref}, UTR ${utr}` }, now, keys);
  await db.query("DELETE FROM payment_openings WHERE claim_id = $1", [c.id]);
  await appendAudit(db, { actorPersonId: p.paidBy, actorRole: role, action: "payment.recorded", entityType: "payment", entityId: paymentId, reason: `${ref} ${c.ref} UTR ${utr}`, ...auditCtx(ctx) }, keys);
  // Queued now, sent by the dispatcher only after this transaction commits.
  await notify(db, { personId: c.studentPersonId, template: "payment.sent", vars: { amount: rupeesText(due), claim: c.ref, utr }, dedupeKey: `payment.sent:${paymentId}` }, now);
  await afterRecorded(db, now); // past today's limit (payments already on their way) or many manual payments: sponsors are told
  return { paymentId, ref };
}

interface PaymentRow {
  id: string; ref: string; claim_id: string; tranche_no: number; amount_paise: string; mode: TransferMode; utr: string; paid_on: string;
  from_account: string; status: "unconfirmed" | "confirmed" | "returned"; paid_by: string; recorded_at: Date; confirmed_via: string | null; confirmed_by: string | null; confirmed_at: Date | null;
}
const PCOLS = "id, ref, claim_id, tranche_no, amount_paise, mode, utr, to_char(paid_on, 'YYYY-MM-DD') AS paid_on, from_account, status, paid_by, recorded_at, confirmed_via, confirmed_by, confirmed_at";

async function lockUnconfirmed(db: Db, id: string): Promise<PaymentRow> {
  const r = (await db.query<PaymentRow>(`SELECT ${PCOLS} FROM payments WHERE id = $1 FOR UPDATE`, [id])).rows[0];
  if (!r) throw new PaymentError("not_found", "Unknown payment");
  if (r.status !== "unconfirmed") throw new PaymentError("not_unconfirmed", `This payment is already ${r.status}`);
  return r;
}

/** PAID (unconfirmed) → PAID, then what follows a payment: a reimbursement is settled, a course waits for its proof. */
async function markConfirmed(db: Db, pay: PaymentRow, via: { by: string | null; statementLineId?: string }, now: Date, keys: Keys): Promise<void> {
  await db.query(
    "UPDATE payments SET status = 'confirmed', confirmed_via = $2, confirmed_by = $3, statement_line_id = $4, confirmed_at = $5 WHERE id = $1",
    [pay.id, via.by ? "person" : "statement", via.by, via.statementLineId ?? null, now],
  );
  const amount = Number(pay.amount_paise);
  await move(db, { kind: "payment.confirm", ref: pay.ref, sourceType: "claim", sourceId: pay.claim_id, createdBy: via.by, from: "payments_unconfirmed", to: "paid_to_students", amountPaise: amount }, now);
  const actor = via.by ? { kind: "staff" as const, personId: via.by, role: "sponsor" as const } : { kind: "system" as const };
  const { claim } = await transition(db, { claimId: pay.claim_id, to: "paid", actor, reason: via.statementLineId ? `${pay.ref} matched on the bank statement` : `${pay.ref} confirmed` }, now, keys);
  // A course on institute dates: the next part is already set aside, and the last one waits for the proof.
  const onDates = claim.claimType === "staged" ? await afterPartPaid(db, claim.id, pay.tranche_no) : null;
  const next = claim.claimType === "reimbursement" || onDates === "last" || (claim.claimType === "staged" && !onDates && pay.tranche_no === 2) ? "settled"
    : onDates === "more" ? "ready_to_pay" : claim.claimType === "staged" ? "awaiting_completion_proof" : null;
  if (claim.claimType === "advance") await startBillClock(db, claim, now, keys); // an advance stays PAID until its bill comes (#71)
  const why = next === "settled" ? "paid in full" : next === "ready_to_pay" ? `part ${pay.tranche_no} paid; the next part is set aside for the institute's next date` : onDates ? `part ${pay.tranche_no} paid; completion proof due before the last part` : "first part paid; completion proof due";
  if (next) await transition(db, { claimId: claim.id, to: next, actor: { kind: "system" }, reason: why }, now, keys);
  await appendAudit(db, { actorPersonId: via.by, actorRole: via.by ? "sponsor" : "system", action: "payment.confirmed", entityType: "payment", entityId: pay.id, reason: via.statementLineId ? `statement line ${via.statementLineId}` : pay.ref }, keys);
}

/** A second person confirms the payment left the fund's bank account. The person who paid cannot, unless they are the only sponsor (one-owner mode). */
export async function confirmPayment(pool: Pool, p: { paymentId: string; confirmedBy: string }, now = new Date(), keys: Keys = getKeys()): Promise<void> {
  await withTransaction(pool, async (db) => {
    const pay = await lockUnconfirmed(db, p.paymentId);
    const alone = pay.paid_by === p.confirmedBy;
    if (alone && !(await soleHolder(db, p.confirmedBy, ["sponsor"]))) throw new PaymentError("same_person", "A different person must confirm a payment you recorded");
    await markConfirmed(db, pay, { by: p.confirmedBy }, now, keys);
    if (alone) await appendAudit(db, { actorPersonId: p.confirmedBy, actorRole: "sponsor", action: "payment.confirmed_alone", entityType: "payment", entityId: pay.id, reason: "the only sponsor recorded and confirmed it" }, keys);
  });
}

/** For the bank statement import (#64): a matching debit line confirms the payment. Runs in the caller's transaction. */
export async function confirmPaymentFromStatement(db: Db, p: { paymentId: string; statementLineId: string }, now = new Date(), keys: Keys = getKeys()): Promise<void> {
  await markConfirmed(db, await lockUnconfirmed(db, p.paymentId), { by: null, statementLineId: p.statementLineId }, now, keys);
}

export interface PaymentItem {
  id: string; ref: string; claimId: string; trancheNo: number; amountPaise: number; mode: TransferMode; utr: string; paidOn: string; fromAccount: string;
  status: "unconfirmed" | "confirmed" | "returned"; paidBy: string; recordedAt: Date; confirmedVia: string | null; confirmedAt: Date | null; canConfirm: boolean;
}

/** Sponsors' payment list, newest first. */
export async function listPayments(db: Db, viewer: string, opts: { status?: "unconfirmed" | "confirmed" | "returned"; limit?: number } = {}): Promise<PaymentItem[]> {
  const { rows } = await db.query<PaymentRow>(
    `SELECT ${PCOLS} FROM payments WHERE ($1::text IS NULL OR status = $1) ORDER BY recorded_at DESC, ref DESC LIMIT $2`, [opts.status ?? null, Math.min(opts.limit ?? 100, 500)],
  );
  const alone = await soleHolder(db, viewer, ["sponsor"]);
  return rows.map((r) => ({
    id: r.id, ref: r.ref, claimId: r.claim_id, trancheNo: r.tranche_no, amountPaise: Number(r.amount_paise), mode: r.mode, utr: r.utr, paidOn: r.paid_on,
    fromAccount: r.from_account, status: r.status, paidBy: r.paid_by, recordedAt: r.recorded_at, confirmedVia: r.confirmed_via, confirmedAt: r.confirmed_at,
    canConfirm: r.status === "unconfirmed" && (r.paid_by !== viewer || alone),
  }));
}

/** Daily: every payment still unconfirmed after the set days is reported to sponsors (once per payment). */
export async function alertUnconfirmedPayments(pool: Pool, now = new Date()): Promise<{ overdue: number; alerted: number }> {
  return withTransaction(pool, async (db) => {
    const days = (await currentRuleSet(db)).values.unconfirmed_alert_days;
    const { rows } = await db.query<{ id: string; ref: string }>(
      "SELECT id, ref FROM payments WHERE status = 'unconfirmed' AND recorded_at <= $1 ORDER BY recorded_at", [new Date(now.getTime() - days * DAY_MS)],
    );
    let alerted = 0;
    for (const r of rows) alerted += await notifyRole(db, "sponsor", { template: "payment.unconfirmed", vars: { ref: r.ref, days }, dedupeKey: `payment.unconfirmed:${r.id}` }, now);
    return { overdue: rows.length, alerted };
  });
}
