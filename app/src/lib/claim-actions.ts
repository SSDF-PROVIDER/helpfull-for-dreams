import { CANCELLABLE } from "./claim-status";
import type { ClaimStatus } from "./claim-status";
import type { ClaimType, SupportPeriod } from "./domain";

/**
 * What a student can do with a claim, by its status (plan section 13.1, "Actions by status"). This is the one list of which
 * action belongs to which status; each action's own logic lives in its own issue, and a screen shows only the actions in
 * BUILT_ACTIONS so far.
 */
export const CLAIM_ACTIONS = ["edit_resubmit", "accept_partial", "cancel", "appeal", "upload_bill", "upload_proof", "not_received", "return_money", "repeat_monthly", "help"] as const;
export type ClaimAction = (typeof CLAIM_ACTIONS)[number];

/** The actions that work today. */
export const BUILT_ACTIONS: ReadonlySet<ClaimAction> = new Set<ClaimAction>(["cancel", "appeal", "not_received", "upload_bill", "upload_proof", "return_money", "repeat_monthly", "help"]);

/** `returnAsked`: a sponsor asked the student to return the unused part of a verified, spent-less bill (bill-checks.ts). */
export function actionsFor(c: { status: ClaimStatus; claimType: ClaimType; supportPeriod: SupportPeriod; returnAsked?: boolean }): ClaimAction[] {
  const s = c.status, out: ClaimAction[] = [];
  if (s === "info_requested") out.push("edit_resubmit");
  if (s === "partly_approved") out.push("accept_partial");
  if (CANCELLABLE.includes(s)) out.push("cancel"); // any time before a payment is recorded
  if (s === "rejected") out.push("appeal");
  if (c.claimType === "advance" && (s === "paid" || s === "bill_overdue")) out.push("upload_bill");
  if (s === "awaiting_completion_proof" || s === "proof_overdue") out.push("upload_proof");
  if (s === "paid_unconfirmed" || s === "paid") out.push("not_received");
  if (s === "bill_overdue" || s === "proof_overdue" || (c.claimType === "advance" && s === "bill_submitted") || (s === "bill_verified" && c.returnAsked)) out.push("return_money");
  if (c.supportPeriod === "monthly" && (s === "paid" || s === "settled")) out.push("repeat_monthly");
  out.push("help"); // any status
  return out;
}
