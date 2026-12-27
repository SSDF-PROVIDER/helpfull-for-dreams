import { tr } from "@/i18n";
/**
 * Fixed vocabularies used by both the code and the database. The database repeats them in CHECK constraints,
 * so db.test checks (see domain-matches-schema.db.test.ts) fail if the two ever differ.
 */
/** Every student status the database accepts (the three below plus the two an admin sets by hand, minus overlap). */
export const STUDENT_STATUSES = ["active", "suspended", "graduated", "expired", "dropped_out"] as const;

/** Statuses that follow the dates (the lifecycle manages these three). */
export const LIFECYCLE_STATUSES = ["active", "graduated", "expired"] as const;
/** Statuses an admin can set by hand. */
export const ADMIN_STATUSES = ["active", "suspended", "dropped_out"] as const;
export type AdminStatus = (typeof ADMIN_STATUSES)[number];

export const PROOF_TYPES = ["id_card", "marksheet", "fee_receipt", "bonafide"] as const;
export type ProofType = (typeof PROOF_TYPES)[number];

export type OtpPurpose = "signup" | "reset" | "contact" | "bank";

/** How often a category's Max renews (plan section 3). */
export const SUPPORT_PERIODS = ["monthly", "per_semester", "per_year", "one_time", "per_incident"] as const;
export type SupportPeriod = (typeof SUPPORT_PERIODS)[number];

/** Reimbursement is allowed in every category; advance and staged (courses) are chosen per category. */
export const CLAIM_TYPES = ["reimbursement", "advance", "staged"] as const;
export type ClaimType = (typeof CLAIM_TYPES)[number];

/**
 * What makes a claim a course claim (decided by a sponsor, never automatic): a category is a course category when it allows the staged
 * kind (paid in two parts), and a claim is a course claim when it is staged OR a reimbursement in such a category. One definition, used
 * wherever the difference matters (routing, assignment, review, appeals, the claim form).
 */
export const isCourseCategory = (category: { claimTypes: readonly ClaimType[] }): boolean => category.claimTypes.includes("staged");
export const isCourseClaim = (claim: { claimType: ClaimType }, category: { claimTypes: readonly ClaimType[] }): boolean => claim.claimType === "staged" || isCourseCategory(category);

/** What a stored document is for (plan section 14). Bank photos are the passbook or cancelled-cheque picture. */
export const DOCUMENT_KINDS = ["claim_proof", "bill", "completion_proof", "bank_proof", "payment_proof", "quotation"] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];

/** pending = in quarantine (the scan has not passed yet), clean = safe to open, infected = refused after the fact and wiped. */
export const SCAN_STATUSES = ["pending", "clean", "infected"] as const;
export type ScanStatus = (typeof SCAN_STATUSES)[number];

/** Why a claim was flagged by the fraud checks (plan section 5). */
export const FLAG_KINDS = ["same_file", "same_bill", "student_flagged", "failed_post_check"] as const;
export type FlagKind = (typeof FLAG_KINDS)[number];

/** Why a student is flagged: all their later claims then need manual approval. */
export const STUDENT_FLAG_REASONS = ["write_off", "failed_post_check", "second_signup"] as const;
export type StudentFlagReason = (typeof STUDENT_FLAG_REASONS)[number];

/** What an emergency is (plan section 3: defined in the Fund Rules). The student says which kind; the approver sees it. */
export const EMERGENCY_KINDS = ["medical", "accident", "death_in_family", "disaster", "urgent_travel", "family_crisis"] as const;
export type EmergencyKind = (typeof EMERGENCY_KINDS)[number];
export const EMERGENCY_KIND_WORDS: Record<EmergencyKind, string> = {
  medical: tr("Medical"), accident: tr("Accident"), death_in_family: tr("Death in the family"), disaster: tr("Disaster (fire, flood, storm...)"),
  urgent_travel: tr("Urgent travel"), family_crisis: tr("Sudden family crisis"),
};

/** Who decides a claim: nobody (automatic), an approver, or a sponsor (courses). */
export const ROUTES = ["auto", "approver", "sponsor"] as const;
export type Route = (typeof ROUTES)[number];

/** Why a claim went where it went (plan section 5). The first group stops an automatic approval; the last two say which rule passed. */
export const ROUTING_REASONS = [
  "flagged", "course", "emergency", "over_typical", "over_auto_limit", "no_documents", "bill_not_checked", "advance_over_min", "advance_auto_off", "needs_second_approval", "monthly_limit",
  "auto_reimbursement", "auto_advance", "auto_recurring", "no_approver",
] as const;
export type RoutingReason = (typeof ROUTING_REASONS)[number];
