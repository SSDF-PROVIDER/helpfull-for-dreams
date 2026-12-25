import type { Pool } from "pg";
import { NOT_RECEIVED_FOR_A_WHILE, actionsFor } from "./claim-actions";
import { getCategoryVersion } from "./categories";
import { getClaim } from "./claims";
import type { Claim } from "./claims";
import { getKeys } from "./crypto";
import type { Keys } from "./crypto";
import type { Db } from "./db-types";
import { DomainError } from "./domain-error";
import { openTicket } from "./messaging";
import { rupeesText } from "./money";
import { currentRuleSet } from "./settings";
import { DAY_MS } from "./time";

/**
 * "Not received" (issue #63, plan sections 8 and 13.1): a student whose payment was recorded but has not reached their bank
 * reports it. The button shows on a claim that is paid (confirmed or not) once the rule `not_received_after_days` (3 by
 * default) has passed since the payment was recorded: bank transfers can take a day or two. Once the claim has moved on from
 * paid (settled, waiting for a course certificate, bill overdue) it stays until the rule `not_received_window_days` (30 by
 * default) has passed since the payment; after that the student uses "Ask for help" on the claim. It opens a ticket of kind
 * not_received that names the payment, so the sponsors see its reference, UTR, amount, date, mode and the account it went
 * to (last 4 digits) beside the student's words; the student's message carries the same reference and UTR. One open
 * report per claim (the tickets' rule): a second press finds the open one.
 */
export class NotReceivedError extends DomainError {
  declare code: "not_found" | "not_paid" | "too_early" | "too_late";
  constructor(code: NotReceivedError["code"], message: string, extra?: Record<string, unknown>) {
    super(code, message, { not_found: 404, not_paid: 409, too_early: 409, too_late: 409 }[code], extra);
  }
}

export interface PaymentFacts {
  paymentId: string; ref: string; utr: string; amountPaise: number; mode: string; paidOn: string; recordedAt: Date;
  status: "unconfirmed" | "confirmed" | "returned"; confirmedVia: "person" | "statement" | null; accountLast4: string | null;
}

interface Row { id: string; ref: string; utr: string; amount_paise: string; mode: string; paid_on: string; recorded_at: Date; status: PaymentFacts["status"]; confirmed_via: PaymentFacts["confirmedVia"]; account_last4: string | null }
const SELECT = `SELECT p.id, p.ref, p.utr, p.amount_paise, p.mode, to_char(p.paid_on, 'YYYY-MM-DD') AS paid_on, p.recorded_at, p.status, p.confirmed_via, b.account_last4
                  FROM payments p LEFT JOIN bank_account_versions b ON b.id = p.bank_account_version_id`;
const toFacts = (r: Row): PaymentFacts => ({
  paymentId: r.id, ref: r.ref, utr: r.utr, amountPaise: Number(r.amount_paise), mode: r.mode, paidOn: r.paid_on, recordedAt: r.recorded_at,
  status: r.status, confirmedVia: r.confirmed_via, accountLast4: r.account_last4,
});

/** The claim's latest payment that was not returned (a course's second part once it is paid), or null. */
export async function latestPayment(db: Db, claimId: string): Promise<PaymentFacts | null> {
  const r = (await db.query<Row>(`${SELECT} WHERE p.claim_id = $1 AND p.status <> 'returned' ORDER BY p.tranche_no DESC, p.recorded_at DESC LIMIT 1`, [claimId])).rows[0];
  return r ? toFacts(r) : null;
}

/** The payment a "not received" ticket is about, for the sponsors' ticket page (null for any other ticket). */
export async function paymentOfTicket(db: Db, ticketId: string): Promise<PaymentFacts | null> {
  const r = (await db.query<Row>(`${SELECT} JOIN tickets t ON t.payment_id = p.id WHERE t.id = $1`, [ticketId])).rows[0];
  return r ? toFacts(r) : null;
}

export interface NotReceivedState {
  payment: PaymentFacts;
  /** When the button appears; it shows only from then on. */
  availableFrom: Date;
  /** When it goes again, for a claim that has moved on from paid (null while the claim is paid: no end). */
  closesAt: Date | null;
  /** Between the two. */
  available: boolean;
  /** Past `closesAt`: too late for this button (an open report is still shown). */
  closed: boolean;
  /** An open "not received" ticket on the claim, if there is one (the button then leads to it). */
  openTicketId: string | null;
}

/** Whether the claim can be reported as not received, and from when; null when no payment is recorded or the status does not allow it. */
export async function notReceivedState(db: Db, claim: Claim, now = new Date()): Promise<NotReceivedState | null> {
  const category = (await getCategoryVersion(db, claim.categoryVersionId))!;
  if (!actionsFor({ status: claim.status, claimType: claim.claimType, supportPeriod: category.supportPeriod }).includes("not_received")) return null;
  const payment = await latestPayment(db, claim.id);
  if (!payment) return null;
  const rules = (await currentRuleSet(db)).values;
  const availableFrom = new Date(payment.recordedAt.getTime() + rules.not_received_after_days * DAY_MS);
  const closesAt = NOT_RECEIVED_FOR_A_WHILE.includes(claim.status) ? new Date(payment.recordedAt.getTime() + rules.not_received_window_days * DAY_MS) : null;
  const closed = closesAt !== null && now >= closesAt;
  const open = (await db.query<{ id: string }>("SELECT id FROM tickets WHERE claim_id = $1 AND kind = 'not_received' AND status <> 'closed'", [claim.id])).rows[0];
  return { payment, availableFrom, closesAt, available: now >= availableFrom && !closed, closed, openTicketId: open?.id ?? null };
}

/**
 * The student reports the payment as not received: a ticket naming the payment, with its reference and UTR in the message and
 * anything the student adds. Refused before the button shows, and on a claim with no payment that can be reported.
 */
export async function reportNotReceived(
  pool: Pool, p: { studentPersonId: string; claimId: string; note?: string }, now = new Date(), keys: Keys = getKeys(),
): Promise<{ ticketId: string }> {
  const claim = await getClaim(pool, p.claimId);
  if (!claim || claim.studentPersonId !== p.studentPersonId) throw new NotReceivedError("not_found", "Unknown claim");
  const state = await notReceivedState(pool, claim, now);
  if (!state) throw new NotReceivedError("not_paid", "No payment on this claim can be reported as not received");
  if (state.closed) throw new NotReceivedError("too_late", `This payment was made more than ${Math.round((state.closesAt!.getTime() - state.payment.recordedAt.getTime()) / DAY_MS)} days ago. Use "Ask for help" on the claim and a sponsor will check it.`);
  if (!state.available) throw new NotReceivedError("too_early", `Bank transfers can take a few days. If it has still not arrived, you can report it from ${state.availableFrom.toISOString().slice(0, 10)}.`, { availableFrom: state.availableFrom });
  const f = state.payment;
  const facts = `Payment ${f.ref} of Rs ${rupeesText(f.amountPaise)} (UTR ${f.utr}, paid on ${f.paidOn}${f.accountLast4 ? ` to the account ending ${f.accountLast4}` : ""}) has not reached me.`;
  const note = p.note?.trim();
  // openTicket checks again, in its own transaction, that the claim is the student's and that no report is already open.
  return openTicket(pool, { studentPersonId: p.studentPersonId, claimId: claim.id, kind: "not_received", paymentId: f.paymentId, body: note ? `${facts}\n\n${note}` : facts }, now, keys);
}
