import type { TemplateKey } from "./notification-templates";

/**
 * The notifications table of plan section 10, written down so a test can hold the code to it (issue #79): every event a person
 * is told about, the templates that tell them, and whether the plan wants it by SMS too (SMS only for codes, payments, blocks and
 * Emergencies). `notification-events.test.ts` checks that each template exists, is sent somewhere in the code, and has SMS text
 * exactly where the plan asks for SMS; the db tests of each feature show it being sent.
 *
 * One event is not sent as a message, and says why: the roll-list import mismatches are shown to the admin on the import screen
 * as they import.
 */
export type Recipient = "student" | "approver" | "sponsor" | "admin" | "owner" | "reviewer";
export interface NotificationEvent {
  to: Recipient;
  /** The event, in the plan's words. */
  event: string;
  templates: readonly TemplateKey[];
  /** The plan asks for SMS as well (at least one of the templates has SMS text). */
  sms: boolean;
  /** Not a message: why, and where it is instead. */
  instead?: string;
}

export const NOTIFICATION_EVENTS: readonly NotificationEvent[] = [
  // ---- student
  { to: "student", event: "One-time code", templates: ["otp.verification", "otp.contact_change"], sms: true },
  { to: "student", event: "Claim submitted", templates: ["claim.submitted"], sms: false },
  { to: "student", event: "Information requested", templates: ["claim.info_requested"], sms: false },
  { to: "student", event: "Decision deferred", templates: ["claim.deferred"], sms: false },
  { to: "student", event: "Possible later support noted, approved or not given (requirements v1.1)", templates: ["later_support.proposed", "later_support.approved", "later_support.declined"], sms: false },
  { to: "student", event: "Approved, partly approved or rejected (also automatic approval)", templates: ["claim.approved", "claim.partly_approved", "claim.rejected"], sms: false },
  { to: "student", event: "Flagged for review", templates: ["claim.flagged"], sms: false },
  { to: "student", event: "Payment sent, with the UTR", templates: ["payment.sent"], sms: true },
  { to: "student", event: "Payment returned by the bank", templates: ["payment.returned"], sms: true },
  { to: "student", event: "Bill due (day 0, 7, 12; SMS on day 12)", templates: ["bill.upload_within", "bill.reminder", "bill.due_soon"], sms: true },
  { to: "student", event: "Blocked", templates: ["claims.blocked"], sms: true },
  { to: "student", event: "Bill verified or mismatched", templates: ["bill.verified", "bill.mismatch"], sms: false },
  { to: "student", event: "Appeal result (decided like any claim)", templates: ["claim.approved", "claim.partly_approved", "claim.rejected"], sms: false },
  { to: "student", event: "Recurring claim to confirm", templates: ["recurring.to_confirm"], sms: false },
  { to: "student", event: "Bank or mobile changed (to the old number too)", templates: ["contact.change_requested", "contact.changed"], sms: true },
  { to: "student", event: "Written off", templates: ["recovery.written_off"], sms: false },
  { to: "student", event: "Allowance reset (June)", templates: ["allowance.reset"], sms: false },
  { to: "student", event: "Graduation warning", templates: ["student.graduation_warning"], sms: false },
  { to: "student", event: "Ticket replies", templates: ["ticket.answered"], sms: false },
  // ---- approver
  { to: "approver", event: "New claim assigned", templates: ["claim.assigned"], sms: false },
  { to: "approver", event: "Emergency claim", templates: ["emergency.claim_to_approvers"], sms: true },
  { to: "approver", event: "Student answered a question", templates: ["claim.info_answered"], sms: false },
  { to: "approver", event: "Response time near", templates: ["claim.response_time_near"], sms: false },
  { to: "approver", event: "Second approval needed", templates: ["claim.second_approval"], sms: false },
  { to: "approver", event: "Bill to verify", templates: ["bill.to_verify"], sms: false },
  { to: "approver", event: "Daily summary", templates: ["approver.daily_summary"], sms: false },
  // ---- sponsor
  { to: "owner", event: "A student asked for well-being support (no details in the message)", templates: ["wellbeing.request"], sms: false },
  { to: "owner", event: "An incident was reported (no details in the message)", templates: ["incident.reported"], sms: false },
  { to: "reviewer", event: "A sponsor asks your advice on a claim", templates: ["review.asked"], sms: false },
  { to: "sponsor", event: "A reviewer gave their advice on a claim (the claim's approver is told too)", templates: ["review.advised"], sms: false },
  { to: "sponsor", event: "Ready to pay (daily digest, with what waits for their confirmation)", templates: ["sponsor.daily_digest"], sms: false },
  { to: "sponsor", event: "Emergency ready to pay (at once)", templates: ["emergency.ready_to_pay"], sms: true },
  { to: "sponsor", event: "Payment or donation waiting for your confirmation", templates: ["sponsor.daily_digest", "donation.to_confirm", "return.to_confirm"], sms: false },
  { to: "sponsor", event: "Unconfirmed for more than 3 days", templates: ["payment.unconfirmed"], sms: false },
  { to: "sponsor", event: "Unmatched bank statement line", templates: ["statement.unmatched_debit", "statement.unmatched_lines"], sms: false },
  { to: "sponsor", event: "\"Not received\" ticket", templates: ["ticket.not_received"], sms: false },
  { to: "sponsor", event: "Escalated or unassigned claim", templates: ["claim.no_approver", "claim.response_time_passed"], sms: false },
  { to: "sponsor", event: "Waiting for funds (in the daily digest)", templates: ["sponsor.daily_digest"], sms: false },
  { to: "sponsor", event: "Second sign-up for one student ID", templates: ["signup.second_attempt"], sms: false },
  { to: "sponsor", event: "Pool low", templates: ["pool.low"], sms: false },
  { to: "sponsor", event: "Reconciliation mismatch (payments pause)", templates: ["payments.state_changed"], sms: false },
  { to: "sponsor", event: "Payments paused", templates: ["payments.state_changed"], sms: false },
  { to: "sponsor", event: "Unaccounted money (day 45)", templates: ["recovery.unaccounted"], sms: false },
  { to: "sponsor", event: "Weekly approver report", templates: ["report.weekly_approvers"], sms: false },
  { to: "sponsor", event: "Monthly impact report", templates: ["report.monthly_impact", "report.monthly_impact_mismatch"], sms: false },
  // ---- admin
  { to: "admin", event: "Roll-list import mismatches", templates: [], sms: false, instead: "shown on the import screen to the admin who imports" },
  { to: "admin", event: "Second sign-up for one student ID", templates: ["signup.second_attempt"], sms: false },
  { to: "admin", event: "Sign-up proofs to review", templates: ["admin.signup_proof"], sms: false },
  { to: "admin", event: "Graduation review list", templates: ["admin.graduation_review"], sms: false },
];
