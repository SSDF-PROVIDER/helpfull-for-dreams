/**
 * The claim status map (plan v0 section 8), as data. The server refuses any move not listed here, and the database
 * holds the same list (claim_transitions) and refuses it too; a test keeps the two in step.
 *
 * Money and bill statuses are included so later phases only add behaviour, not new moves. Each phase's issue
 * decides when its moves happen (payments #62/#63/#65, bills #71/#72, course proof #74, recovery #73).
 */
export const CLAIM_STATUSES = [
  "draft", "submitted", "flagged", "auto_approved", "awaiting_approver", "info_requested", "rejected", "appealed",
  "partly_approved", "awaiting_second_approval", "approved", "deferred",
  // money (Phase 4)
  "waiting_for_funds", "ready_to_pay", "paid_unconfirmed", "paid", "payment_returned",
  // bills and course proof (Phase 5)
  "bill_overdue", "bill_submitted", "bill_verified", "awaiting_completion_proof", "proof_submitted", "proof_overdue",
  // closed
  "settled", "returned", "adjusted", "written_off", "cancelled", "expired",
] as const;
export type ClaimStatus = (typeof CLAIM_STATUSES)[number];

/** A person's decision that approves: in full, in part, or as the first of two approvals. */
export const APPROVING_STATUSES: readonly ClaimStatus[] = ["approved", "partly_approved", "awaiting_second_approval"];

/** Every allowed move: from → the statuses it may go to. */
export const TRANSITIONS: Readonly<Record<ClaimStatus, readonly ClaimStatus[]>> = {
  draft: ["submitted", "cancelled", "expired"],
  submitted: ["flagged", "auto_approved", "awaiting_approver", "cancelled"],
  flagged: ["awaiting_approver", "cancelled"],
  auto_approved: ["waiting_for_funds", "ready_to_pay", "cancelled"],
  awaiting_approver: ["info_requested", "rejected", "partly_approved", "approved", "awaiting_second_approval", "deferred", "cancelled"],
  // Decided later (requirements v1.1, FR-06): on the date the decider chose it is waiting for an approver again, by itself.
  deferred: ["awaiting_approver", "cancelled"],
  info_requested: ["awaiting_approver", "cancelled", "expired"],
  rejected: ["appealed"],
  appealed: ["rejected", "partly_approved", "approved", "awaiting_second_approval", "cancelled"],
  partly_approved: ["approved", "cancelled"],
  awaiting_second_approval: ["approved", "partly_approved", "rejected", "cancelled"], // a part over the threshold goes to the student after the second approval (#50)
  approved: ["waiting_for_funds", "ready_to_pay", "cancelled"],
  waiting_for_funds: ["ready_to_pay", "cancelled", "expired"],
  ready_to_pay: ["paid_unconfirmed", "waiting_for_funds", "cancelled"],
  paid_unconfirmed: ["paid", "payment_returned"],
  // A course on the institute's dates (v1.1): once a part is confirmed the next one, already set aside, is ready to pay again.
  paid: ["payment_returned", "settled", "bill_submitted", "bill_overdue", "awaiting_completion_proof", "ready_to_pay"],
  payment_returned: ["ready_to_pay"],
  bill_overdue: ["bill_submitted", "returned", "adjusted", "written_off"],
  bill_submitted: ["bill_verified", "bill_overdue"],
  bill_verified: ["settled", "returned", "adjusted", "written_off"],
  awaiting_completion_proof: ["proof_submitted", "proof_overdue", "payment_returned"],
  // A verified proof releases part 2: set aside at once, or in the funds queue when the fund is short (#74).
  proof_submitted: ["ready_to_pay", "waiting_for_funds", "awaiting_completion_proof", "proof_overdue"],
  proof_overdue: ["proof_submitted", "returned", "adjusted", "written_off"],
  // A bank can send the money back days after a payment was confirmed (#65), so SETTLED can still become PAYMENT RETURNED.
  settled: ["payment_returned"], returned: [], adjusted: [], written_off: [], cancelled: [], expired: [],
};

export const canMove = (from: ClaimStatus, to: ClaimStatus): boolean => TRANSITIONS[from]?.includes(to) ?? false;
/** Nothing more is expected (only a bank returning a settled payment can reopen it). */
export const isClosed = (s: ClaimStatus): boolean => TRANSITIONS[s].every((to) => to === "payment_returned");

/** A student may add documents to a draft, and to a claim the approver asked a question about (the details stay as submitted). */
export const TAKES_DOCUMENTS: readonly ClaimStatus[] = ["draft", "info_requested"];

/** A claim waiting for a person's decision: first, deferred, second approval or appeal. */
export const AWAITING_DECISION: readonly ClaimStatus[] = ["awaiting_approver", "flagged", "deferred", "awaiting_second_approval", "appealed"];

/** "Student can CANCEL any time before a payment is recorded." */
export const CANCELLABLE: readonly ClaimStatus[] = CLAIM_STATUSES.filter((s) => canMove(s, "cancelled"));

/**
 * Moves only the student makes (submit, answer a question, accept a part approval, appeal, cancel, upload a bill
 * or proof). Staff never make them for the student; the system may (for example the reply timer).
 */
export const STUDENT_MOVES: ReadonlySet<string> = new Set([
  "draft>submitted", "info_requested>awaiting_approver", "partly_approved>approved", "rejected>appealed",
  "paid>bill_submitted", "bill_overdue>bill_submitted", "awaiting_completion_proof>proof_submitted", "proof_overdue>proof_submitted",
  ...CANCELLABLE.map((s) => `${s}>cancelled`),
]);

export type ActorKind = "student" | "staff" | "system";

/** Whether this kind of actor may make this move (the map itself is checked separately). */
export function actorMayMove(actor: ActorKind, from: ClaimStatus, to: ClaimStatus): boolean {
  if (actor === "system") return true;
  const studentMove = STUDENT_MOVES.has(`${from}>${to}`);
  return actor === "student" ? studentMove : !studentMove;
}

/**
 * Statuses with a clock: when the claim enters one, the deadline is stored on the claim (from the claim's rule
 * version) and the timer job moves it on once that moment has passed, also after downtime.
 */
export const TIMERS = {
  draft: { setting: "draft_expiry_days", to: "expired" },
  info_requested: { setting: "info_requested_expiry_days", to: "expired" },
  partly_approved: { setting: "partly_approved_reply_days", to: "cancelled" },
  waiting_for_funds: { setting: "waiting_for_funds_expiry_days", to: "expired" },
} as const satisfies Partial<Record<ClaimStatus, { setting: string; to: ClaimStatus }>>;
export type TimedStatus = keyof typeof TIMERS;
export const isTimed = (s: ClaimStatus): s is TimedStatus => s in TIMERS;

/** Plain words for screens and the student's timeline. */
export const STATUS_LABELS: Record<ClaimStatus, string> = {
  draft: "Draft", submitted: "Submitted", flagged: "Being checked", auto_approved: "Approved", awaiting_approver: "Waiting for an approver",
  info_requested: "More information needed", rejected: "Rejected", appealed: "Appeal under review", partly_approved: "Part approved: your reply needed",
  awaiting_second_approval: "Waiting for a second approval", approved: "Approved", deferred: "Decision deferred", waiting_for_funds: "Approved: waiting for funds",
  ready_to_pay: "Ready to pay", paid_unconfirmed: "Paid (being confirmed)", paid: "Paid", payment_returned: "Payment returned: check your bank details",
  bill_overdue: "Bill overdue", bill_submitted: "Bill submitted", bill_verified: "Bill verified", awaiting_completion_proof: "Waiting for completion proof",
  proof_submitted: "Proof submitted", proof_overdue: "Completion proof overdue", settled: "Settled", returned: "Money returned", adjusted: "Adjusted",
  written_off: "Written off", cancelled: "Cancelled", expired: "Expired",
};
