/**
 * The permission matrix from plan section 1, as data. One entry per row of the
 * table; tests check every entry for every role. Change the plan and this file
 * together.
 */
export const ROLES = ["student", "approver", "sponsor", "admin", "owner"] as const;
export type Role = (typeof ROLES)[number];
/** Everyone except students. A person with a student account can never hold one of these. */
export const STAFF_ROLES = ROLES.filter((r) => r !== "student") as Exclude<Role, "student">[];
/** The staff roles an owner can create (two owners must approve). */
export const CREATABLE_ROLES = ["sponsor", "admin"] as const;

export interface Grant {
  /** "own" = only the person's own records; "limited" = a reduced view described in `note`. */
  scope?: "own" | "limited";
  /** The action needs a second, distinct person to complete. */
  twoPerson?: boolean;
  note?: string;
}

interface Entry {
  row: string; // wording of the matrix row in the plan
  grants: Partial<Record<Role, Grant>>;
}

export const MATRIX = {
  "profile.edit_own": { row: "Sign up, edit own profile and bank details", grants: { student: { scope: "own" } } },
  "claim.submit_and_follow": { row: "Submit claim, upload bill, appeal, view own timeline, raise ticket", grants: { student: { scope: "own" } } },
  "claim.decide": { row: "Approve / reject / request info (within own limit)", grants: { approver: {}, sponsor: { twoPerson: true, note: "fallback when no approver is available" } } },
  "bill.verify": { row: "Verify bills", grants: { approver: {}, sponsor: {} } },
  "course.decide_and_verify_proof": { row: "Approve / reject course claims, verify completion proof", grants: { sponsor: { note: "a second sponsor is needed above ₹10,000" } } },
  "student.view_identity": { row: "See student name, ID, passing year", grants: { student: { scope: "own" }, approver: {}, sponsor: {}, admin: {} } },
  "student.view_contact_and_full_bank": { row: "See student mobile, email, full bank number", grants: { student: { scope: "own" }, sponsor: {} } },
  "student.view_bank_last4": { row: "See student bank number (last 4 digits only)", grants: { approver: { scope: "limited", note: "last 4 digits only" } } },
  "student.edit_record": { row: "Edit student records (ID, passing year, status)", grants: { admin: {} } },
  // Contact details (mobile, email) and bank details can be changed only by the student, with a code and a
  // 48 hour cooling-off (plan section 6, risk #19). No staff role may edit them, so there is no such action.
  "student.edit_name": { row: "Edit student name after sign-up", grants: { sponsor: { twoPerson: true }, admin: { twoPerson: true } } },
  "account.recovery_review": { row: "Review lost-phone recovery requests (identity check)", grants: { admin: {} } },
  "rolllist.import_and_review_proofs": { row: "Import roll list; review fallback sign-up proofs", grants: { admin: {} } },
  "student.view_proof_image": { row: "See ID card / proof image", grants: { student: { scope: "own" }, admin: { scope: "limited", note: "during fallback review only" } } },
  "rules.manage": { row: "Categories, amounts, caps, auto-approve rule, grace days", grants: { sponsor: { twoPerson: true } } },
  "money.record_pay_confirm": { row: "Record donations, pay claims, confirm payments, import bank statement", grants: { sponsor: {} } },
  "money.refund_writeoff_reconcile": { row: "Refunds, write-offs, reconciliation", grants: { sponsor: { twoPerson: true } } },
  "payments.pause": { row: "Pause all payments", grants: { sponsor: {} } },
  "payments.resume": { row: "Resume all payments", grants: { sponsor: { twoPerson: true } } },
  "approvers.manage": { row: "Create / limit / deactivate approvers", grants: { sponsor: { twoPerson: true } } },
  "tickets.handle": { row: "Help tickets and grievances", grants: { sponsor: {} } },
  "staff.create_and_settings": { row: "Create sponsors and admins, global settings", grants: { owner: { twoPerson: true } } },
  "audit.view": { row: "Full audit log, reports", grants: { approver: { scope: "own", note: "own activity" }, sponsor: {}, admin: { scope: "own", note: "own actions" }, owner: {} } },
} as const satisfies Record<string, Entry>;

export type Action = keyof typeof MATRIX;
export const ACTIONS = Object.keys(MATRIX) as Action[];

export type Decision =
  | { allowed: false }
  | { allowed: true; scope?: "own" | "limited"; twoPerson: boolean; note?: string };

/**
 * True when the person can do this action only because they are an approver: no other role they hold grants it. Those are the actions
 * that wait for the confidentiality agreement (issue #47). Worked out from the matrix, so a new approver action is covered by itself.
 */
export function reliesOnApproverRole(roles: readonly Role[], action: Action): boolean {
  const grants = MATRIX[action].grants as Partial<Record<Role, Grant>>;
  return roles.includes("approver") && "approver" in grants && !roles.some((r) => r !== "approver" && r in grants);
}

/** A staff person whose only staff role is approver: the one kind of person who is sent to the agreement page first. */
export const isApproverOnly = (roles: readonly Role[]): boolean => roles.includes("approver") && !roles.some((r) => r !== "approver" && r !== "student");

/** The most permissive grant among the person's roles (a person may hold several). */
export function authorize(roles: readonly Role[], action: Action): Decision {
  const grants = MATRIX[action].grants as Partial<Record<Role, Grant>>;
  const held = roles.map((r) => grants[r]).filter((g): g is Grant => g !== undefined);
  if (held.length === 0) return { allowed: false };
  // Prefer a grant with the widest scope and without a second-person requirement.
  const best = [...held].sort((a, b) => rank(a) - rank(b))[0]!;
  return { allowed: true, scope: best.scope, twoPerson: best.twoPerson === true, note: best.note };
}

const rank = (g: Grant) => (g.scope ? 1 : 0) + (g.twoPerson ? 2 : 0);
