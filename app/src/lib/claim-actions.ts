import { CANCELLABLE } from "./claim-status";
import type { ClaimStatus } from "./claim-status";
import type { ClaimType, SupportPeriod } from "./domain";

/**
 * What a student can do with a claim, by its status (plan section 13.1, "Actions by status"). This is the one list of which
 * action belongs to which status; each action's own logic lives in its own module.
 */
export const CLAIM_ACTIONS = ["edit_resubmit", "accept_partial", "cancel", "appeal", "upload_bill", "upload_proof", "not_received", "return_money", "repeat_monthly", "help"] as const;
export type ClaimAction = (typeof CLAIM_ACTIONS)[number];

/**
 * Where the latest payment may not have reached the student, so "Not received" is offered: any time while the claim is paid, and
 * for a while (the rule `not_received_window_days`, see not-received.ts) once it has moved on: a reimbursement or a course's last
 * part is settled as soon as its payment is confirmed, a course waits for its certificate after part 1, and a bill can be overdue
 * because the money never came.
 */
export const NOT_RECEIVED_WHILE_PAID: readonly ClaimStatus[] = ["paid_unconfirmed", "paid"];
export const NOT_RECEIVED_FOR_A_WHILE: readonly ClaimStatus[] = ["settled", "awaiting_completion_proof", "proof_overdue", "bill_overdue"];

/** `returnAsked`: a sponsor asked the student to return the unused part of a verified, spent-less bill (bill-checks.ts). */
export function actionsFor(c: { status: ClaimStatus; claimType: ClaimType; supportPeriod: SupportPeriod; returnAsked?: boolean }): ClaimAction[] {
  const s = c.status, out: ClaimAction[] = [];
  if (s === "info_requested") out.push("edit_resubmit");
  if (s === "partly_approved") out.push("accept_partial");
  if (CANCELLABLE.includes(s)) out.push("cancel"); // any time before a payment is recorded
  if (s === "rejected") out.push("appeal");
  if (c.claimType === "advance" && (s === "paid" || s === "bill_overdue")) out.push("upload_bill");
  if (s === "awaiting_completion_proof" || s === "proof_overdue") out.push("upload_proof");
  if (NOT_RECEIVED_WHILE_PAID.includes(s) || NOT_RECEIVED_FOR_A_WHILE.includes(s)) out.push("not_received");
  if (s === "bill_overdue" || s === "proof_overdue" || (c.claimType === "advance" && s === "bill_submitted") || (s === "bill_verified" && c.returnAsked)) out.push("return_money");
  if (c.supportPeriod === "monthly" && (s === "paid" || s === "settled")) out.push("repeat_monthly");
  out.push("help"); // any status
  return out;
}
