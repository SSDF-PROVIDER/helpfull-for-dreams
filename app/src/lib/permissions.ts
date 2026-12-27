/**
 * The permission matrix from plan section 1, as data. One entry per row of the
 * table; tests check every entry for every role. Change the plan and this file
 * together.
 */
export const ROLES = ["student", "approver", "sponsor", "admin", "owner", "volunteer", "reviewer"] as const;
export type Role = (typeof ROLES)[number];
/** Everyone except students. A person with a student account can never hold one of these. */
export const STAFF_ROLES = ROLES.filter((r) => r !== "student") as Exclude<Role, "student">[];
/** The staff roles an owner can create (two owners must approve). */
export const CREATABLE_ROLES = ["sponsor", "admin", "volunteer", "reviewer"] as const;
export type CreatableRole = (typeof CREATABLE_ROLES)[number];
/**
 * Roles one owner adds or removes alone, with no second owner (decided 2026-12-27): a reviewer only advises on the
 * claims a sponsor gives them and never decides or pays. Every other role an owner creates needs a second owner.
 */
export const ONE_OWNER_ROLES = ["reviewer"] as const satisfies readonly CreatableRole[];
export type OneOwnerRole = (typeof ONE_OWNER_ROLES)[number];
export const isOneOwnerRole = (r: string): r is OneOwnerRole => (ONE_OWNER_ROLES as readonly string[]).includes(r);
/** Roles that read students' claims and so accept the confidentiality agreement first (issue #47). */
export const CONFIDENTIAL_ROLES = ["approver", "reviewer"] as const satisfies readonly Role[];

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
  "account.recovery_review": { row: "Review lost-access recovery requests (identity check)", grants: { admin: {} } },
  "rolllist.import_and_review_proofs": { row: "Import roll list; review fallback sign-up proofs", grants: { admin: {} } },
  "student.view_proof_image": { row: "See ID card / proof image", grants: { student: { scope: "own" }, sponsor: { scope: "limited", note: "beside a bank check only" }, admin: { scope: "limited", note: "sign-up proofs only, while they are kept" } } },
  "rules.manage": { row: "Categories, amounts, caps, auto-approve rule, grace days", grants: { sponsor: { twoPerson: true } } },
  "money.record_pay_confirm": { row: "Record donations, pay claims, confirm payments, import bank statement", grants: { sponsor: {} } },
  // Requirements v1.1, section 2: a volunteer pays what is already approved and set aside, and records the proof. They see
  // the payee's bank details on the Pay list only: no claim, no document (so no medical attachment), and they change no amount.
  "payments.disburse": { row: "Pay approved amounts and record the proof of transfer", grants: { sponsor: {}, volunteer: { scope: "limited", note: "the Pay list only: no claims, documents or amounts to change" } } },
  "wellbeing.handle": { row: "Read and follow up students' well-being requests", grants: { owner: {} } },
  // Requirements v1.1, section 2: a reviewer reads only the claims a sponsor gave them, and advises; they decide nothing.
  "claim.open_assigned": { row: "Open a claim given to you, and its documents in the watermarked viewer", grants: { approver: { scope: "own" }, sponsor: {}, reviewer: { scope: "own", note: "only the claims a sponsor asked them to advise on, never a health claim" } } },
  "claim.advise": { row: "Advise on a claim a sponsor gave you (approve, decline or not sure)", grants: { reviewer: { scope: "own" } } },
  "claim.ask_reviewer": { row: "Ask a reviewer to advise on a claim", grants: { sponsor: {} } },
  // FR-15: anyone may report an incident; only the owners read and handle reports.
  "incident.report": { row: "Report an incident (a threat, harassment, a safety or privacy problem)", grants: { student: { scope: "own" }, approver: { scope: "own" }, sponsor: { scope: "own" }, admin: { scope: "own" }, owner: {}, volunteer: { scope: "own" }, reviewer: { scope: "own" } } },
  "incident.handle": { row: "Read and handle incident reports", grants: { owner: {} } },
  "money.refund_writeoff_reconcile": { row: "Refunds, write-offs, reconciliation", grants: { sponsor: { twoPerson: true } } },
  "payments.pause": { row: "Pause all payments", grants: { sponsor: {} } },
  "payments.resume": { row: "Resume all payments", grants: { sponsor: { twoPerson: true } } },
  "approvers.manage": { row: "Create / limit / deactivate approvers", grants: { sponsor: { twoPerson: true } } },
  "tickets.handle": { row: "Help tickets and grievances", grants: { sponsor: {} } },
  "staff.create_and_settings": { row: "Create sponsors and admins, global settings", grants: { owner: { twoPerson: true } } },
  "audit.view": { row: "Full audit log, reports", grants: { approver: { scope: "own", note: "own activity" }, sponsor: {}, admin: { scope: "own", note: "own actions" }, owner: {}, volunteer: { scope: "own", note: "own actions" }, reviewer: { scope: "own", note: "own actions" } } },
} as const satisfies Record<string, Entry>;

export type Action = keyof typeof MATRIX;
export const ACTIONS = Object.keys(MATRIX) as Action[];

export type Decision =
  | { allowed: false }
  | { allowed: true; scope?: "own" | "limited"; twoPerson: boolean; note?: string };

/**
 * True when being an approver changes what this person may do with the action: without that role they would be refused, or would get a
 * narrower view, or would need a second person. Those are the actions that wait for the confidentiality agreement (issue #47). Worked
 * out by comparing the two decisions, so a new approver action is covered by itself, and a person whose other role already
 * gives the same access is not held up.
 */
export function reliesOnApproverRole(roles: readonly Role[], action: Action): boolean {
  const confidential = (r: Role) => (CONFIDENTIAL_ROLES as readonly Role[]).includes(r);
  if (!roles.some(confidential)) return false;
  const [with_, without] = [authorize(roles, action), authorize(roles.filter((r) => !confidential(r)), action)];
  return with_.allowed && (!without.allowed || without.scope !== with_.scope || without.twoPerson !== with_.twoPerson);
}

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
