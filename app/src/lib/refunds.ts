import type { Pool } from "pg";
import { appendAudit } from "./audit";
import { getKeys } from "./crypto";
import type { Keys } from "./crypto";
import type { Db } from "./db-types";
import { DomainError } from "./domain-error";
import { move, reverse } from "./ledger";
import { TRANSFER_MODES, rupeesText } from "./money";
import type { TransferMode } from "./money";
import { normaliseUtr } from "./payments";
import { uniqueViolation } from "./pg-errors";
import { nextReference } from "./references";
import { currentRuleSet } from "./settings";
import { pastDateProblem } from "./time";
import { withTransaction } from "./tx";
import { approveAndExecute, needsSecondPerson, requestAction } from "./two-person";
import type { PendingAction } from "./two-person";

/**
 * Refunds and reversals (issue #69, plan v0 section 6): sponsor only, with a reason and a step-up check; above the
 * refund threshold (₹5,000 [default]) a second sponsor approves before anything happens.
 *
 * - Refund (REF-...): confirmed donation money paid back to the donor. Approved: the amount leaves the pool and is
 *   set aside (trust_bank → reserved). A sponsor pays it in net banking and records the UTR (reserved →
 *   sponsor_funds); the bank statement (#64) then links the debit. At most what the donation was, in all.
 * - Reversal: a donation a PERSON confirmed by mistake (the money never arrived, so no statement shows it) is taken
 *   back out of the ledger: its record and confirmation are reversed and it is marked reversed.
 *
 * Both need the money to be in the pool: the ledger refuses to take out what is already set aside for claims.
 */
export class RefundError extends DomainError {
  constructor(code: "invalid" | "not_found" | "not_confirmed" | "too_much" | "on_statement" | "has_refunds" | "not_approved" | "duplicate_utr", message: string, extra: Record<string, unknown> = {}) {
    super(code, message, { invalid: 400, not_found: 404, not_confirmed: 409, too_much: 409, on_statement: 409, has_refunds: 409, not_approved: 409, duplicate_utr: 409 }[code], extra);
  }
}

type Request = { type: "refund"; donationId: string; amountPaise: number } | { type: "reversal"; donationId: string };
type Outcome = { done: true; refundId?: string; ref?: string } | { done: false; pendingId: string };

interface DonationRow { id: string; ref: string; amount_paise: string; status: string; confirmed_via: string | null; statement_line_id: string | null; refunded: string }

async function lockDonation(db: Db, id: string): Promise<DonationRow & { amount: number; left: number }> {
  const d = (await db.query<DonationRow>(
    `SELECT d.id, d.ref, d.amount_paise, d.status, d.confirmed_via, d.statement_line_id,
            (SELECT COALESCE(sum(amount_paise), 0) FROM refunds WHERE donation_id = d.id) AS refunded
       FROM donations d WHERE d.id = $1 FOR UPDATE`, [id],
  )).rows[0];
  if (!d) throw new RefundError("not_found", "Unknown donation");
  if (d.status !== "confirmed") throw new RefundError("not_confirmed", `Only a confirmed donation can be refunded or reversed; this one is ${d.status}`);
  const amount = Number(d.amount_paise);
  return { ...d, amount, left: amount - Number(d.refunded) };
}

/** Checks the request against the donation as it is now (again when a second person approves). Returns the amount. */
function check(d: Awaited<ReturnType<typeof lockDonation>>, r: Request): number {
  if (r.type === "refund") {
    if (r.amountPaise > d.left) throw new RefundError("too_much", `At most Rs ${rupeesText(d.left)} of ${d.ref} can still be refunded`, { maxPaise: d.left });
    return r.amountPaise;
  }
  if (d.statement_line_id || d.confirmed_via !== "person") throw new RefundError("on_statement", "The bank statement shows this money arrived: refund it instead");
  if (d.left !== d.amount) throw new RefundError("has_refunds", "Part of this donation was refunded, so it cannot be reversed");
  return d.amount;
}

async function execute(db: Db, r: Request, by: { requestedBy: string; approvedBy: string | null; actionId: string | null; reason: string }, now: Date, keys: Keys): Promise<{ refundId?: string; ref?: string }> {
  const d = await lockDonation(db, r.donationId);
  const amountPaise = check(d, r);
  const actor = by.approvedBy ?? by.requestedBy;
  if (r.type === "reversal") {
    for (const kind of ["donation.confirm", "donation.record"]) {
      const tx = (await db.query<{ id: string }>("SELECT id FROM ledger_transactions WHERE source_type = 'donation' AND source_id = $1 AND kind = $2", [d.id, kind])).rows[0]!;
      await reverse(db, { transactionId: tx.id, kind: "donation.reverse", createdBy: actor, memo: by.reason }, now);
    }
    await db.query("UPDATE donations SET status = 'reversed', reversed_by = $2, reversed_at = $3, reverse_reason = $4, reverse_approved_by = $5 WHERE id = $1",
      [d.id, by.requestedBy, now, by.reason, by.approvedBy]);
    await appendAudit(db, { actorPersonId: actor, actorRole: "sponsor", action: "donation.reversed", entityType: "donation", entityId: d.id, reason: `${d.ref}: ${by.reason}` }, keys);
    return {};
  }
  const ref = await nextReference(db, "refund", now);
  const refundId = (await db.query<{ id: string }>(
    `INSERT INTO refunds (ref, donation_id, amount_paise, reason, requested_by, approved_by, action_id, approved_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
    [ref, d.id, amountPaise, by.reason, by.requestedBy, by.approvedBy, by.actionId, now],
  )).rows[0]!.id;
  await move(db, { kind: "refund.approve", ref, sourceType: "refund", sourceId: refundId, createdBy: actor, from: "trust_bank", to: "reserved", amountPaise, memo: `refund of ${d.ref}` }, now);
  await appendAudit(db, { actorPersonId: actor, actorRole: "sponsor", action: "refund.approved", entityType: "refund", entityId: refundId, reason: `${ref} of ${d.ref}: ${by.reason}` }, keys);
  return { refundId, ref };
}

/**
 * A sponsor asks to refund part or all of a donation, or to reverse it. At or below the threshold it happens at once;
 * above it, a second sponsor approves it (`POST /api/approvals/{id}/approve`, kind "refund").
 */
export async function requestRefund(
  pool: Pool, p: ({ type: "refund"; amountPaise: number } | { type: "reversal" }) & { donationId: string; requestedBy: string; reason: string }, now = new Date(), keys: Keys = getKeys(),
): Promise<Outcome> {
  const reason = p.reason?.trim() ?? "";
  if (reason.length < 3 || reason.length > 500) throw new RefundError("invalid", "Give a reason (3 to 500 characters)");
  if (p.type === "refund" && (!Number.isSafeInteger(p.amountPaise) || p.amountPaise <= 0)) throw new RefundError("invalid", "The amount must be a positive whole number of paise");
  const r: Request = p.type === "refund" ? { type: "refund", donationId: p.donationId, amountPaise: p.amountPaise } : { type: "reversal", donationId: p.donationId };
  return withTransaction(pool, async (db) => {
    const amountPaise = check(await lockDonation(db, p.donationId), r);
    const threshold = (await currentRuleSet(db)).values.refund_two_person_threshold_paise;
    if (!needsSecondPerson(amountPaise, threshold)) return { done: true as const, ...(await execute(db, r, { requestedBy: p.requestedBy, approvedBy: null, actionId: null, reason }, now, keys)) };
    const pendingId = await requestAction(db, { kind: "refund", initiatedBy: p.requestedBy, subject: p.donationId, payload: { ...r, amountPaise }, reason }, now, keys);
    return { done: false as const, pendingId };
  });
}

/** The second sponsor approves a refund or reversal above the threshold. Checked again against the donation now. */
export const approveRefund = (pool: Pool, p: { id: string; approvedBy: string }, now = new Date(), keys: Keys = getKeys()) =>
  approveAndExecute(pool, p, (db, a: PendingAction) =>
    execute(db, a.payload as unknown as Request, { requestedBy: a.initiatedBy, approvedBy: p.approvedBy, actionId: a.id, reason: a.reason ?? "" }, now, keys), now, keys);

/** A sponsor paid an approved refund in net banking and records it. */
export async function recordRefundPaid(pool: Pool, p: { refundId: string; paidBy: string; utr: string; mode: TransferMode; paidOn: string }, now = new Date(), keys: Keys = getKeys()): Promise<void> {
  const utr = normaliseUtr(p.utr ?? "");
  const problems: string[] = [];
  if (!/^[A-Z0-9]{6,30}$/.test(utr)) problems.push("UTR: 6 to 30 letters and digits, as the bank shows it");
  if (!TRANSFER_MODES.includes(p.mode)) problems.push(`mode: one of ${TRANSFER_MODES.join(", ")}`);
  const date = pastDateProblem("date paid", p.paidOn, now);
  if (date) problems.push(date);
  if (problems.length > 0) throw new RefundError("invalid", "The refund payment has mistakes", { problems });
  await withTransaction(pool, async (db) => {
    const r = (await db.query<{ ref: string; amount_paise: string; status: string; approved_at: Date }>("SELECT ref, amount_paise, status, approved_at FROM refunds WHERE id = $1 FOR UPDATE", [p.refundId])).rows[0];
    if (!r) throw new RefundError("not_found", "Unknown refund");
    if (r.status !== "approved") throw new RefundError("not_approved", "This refund is already paid");
    try {
      await db.query("UPDATE refunds SET status = 'paid', utr = $2, mode = $3, paid_on = $4, paid_by = $5, paid_at = $6 WHERE id = $1", [p.refundId, utr, p.mode, p.paidOn, p.paidBy, now]);
    } catch (e) {
      if (uniqueViolation(e) === "refunds_utr") throw new RefundError("duplicate_utr", "This UTR is already recorded for another refund");
      throw e;
    }
    await move(db, { kind: "refund.paid", ref: r.ref, sourceType: "refund", sourceId: p.refundId, createdBy: p.paidBy, from: "reserved", to: "sponsor_funds", amountPaise: Number(r.amount_paise), memo: `UTR ${utr}` }, now);
    await appendAudit(db, { actorPersonId: p.paidBy, actorRole: "sponsor", action: "refund.paid", entityType: "refund", entityId: p.refundId, reason: `${r.ref}, UTR ${utr}` }, keys);
  });
}

export interface Refund {
  id: string; ref: string; donationId: string; donationRef: string; amountPaise: number; reason: string; status: "approved" | "paid";
  requestedBy: string; approvedBy: string | null; approvedAt: Date; utr: string | null; paidOn: string | null; onStatement: boolean;
}

/** Sponsors' list: refunds to pay first, then the rest, newest first. */
export async function listRefunds(db: Db, limit = 100): Promise<Refund[]> {
  const { rows } = await db.query<{
    id: string; ref: string; donation_id: string; donation_ref: string; amount_paise: string; reason: string; status: "approved" | "paid";
    requested_by: string; approved_by: string | null; approved_at: Date; utr: string | null; paid_on: string | null; statement_line_id: string | null;
  }>(
    `SELECT r.id, r.ref, r.donation_id, d.ref AS donation_ref, r.amount_paise, r.reason, r.status, r.requested_by, r.approved_by, r.approved_at, r.utr,
            to_char(r.paid_on, 'YYYY-MM-DD') AS paid_on, r.statement_line_id
       FROM refunds r JOIN donations d ON d.id = r.donation_id ORDER BY r.status = 'paid', r.approved_at DESC LIMIT $1`, [Math.min(limit, 500)],
  );
  return rows.map((r) => ({
    id: r.id, ref: r.ref, donationId: r.donation_id, donationRef: r.donation_ref, amountPaise: Number(r.amount_paise), reason: r.reason, status: r.status,
    requestedBy: r.requested_by, approvedBy: r.approved_by, approvedAt: r.approved_at, utr: r.utr, paidOn: r.paid_on, onStatement: r.statement_line_id !== null,
  }));
}
