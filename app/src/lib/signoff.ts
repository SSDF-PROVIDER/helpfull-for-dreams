import { formatRupees, rupees } from "./money";
import { fundShares } from "./instalments";

/**
 * The founder sign-off pack (requirements v1.1, section 11: "a requirements-to-test traceability matrix, clickable
 * wireframes, schema, installment worked example and implementation milestones for founder sign-off"). Built from the
 * code by `npm run signoff`, so it never goes stale: the matrix from the tests named here (a test checks they exist),
 * the screens from the pages, the schema from the database, and the worked example from the same function that pays.
 */
export interface Requirement { id: string; text: string; tests: readonly string[] }

/** Section 8 (functional requirements) and section 10 (acceptance tests), each with the test files that prove it. */
export const REQUIREMENTS: readonly Requirement[] = [
  { id: "FR-01", text: "Authenticate users and verify enrollment/graduation eligibility.", tests: ["student-auth.db.test.ts", "staff-auth.db.test.ts", "card-signup.db.test.ts", "roll-list.db.test.ts", "lifecycle.db.test.ts"] },
  { id: "FR-02", text: "Manage fund contributions, cash balance, commitments, disbursements and refunds.", tests: ["donations.db.test.ts", "ledger.db.test.ts", "funds.db.test.ts", "payments.db.test.ts", "refunds-returns.db.test.ts"] },
  { id: "FR-03", text: "Configure and version categories, eligibility, windows and documents.", tests: ["categories.db.test.ts", "categories.test.ts", "requirements-v1-1.db.test.ts", "requirements-v1-1-last.db.test.ts", "starting-categories.db.test.ts"] },
  { id: "FR-04", text: "Support drafts, multi-line applications, quotations and secure uploads.", tests: ["claim-form.db.test.ts", "claim-form.test.ts", "documents.db.test.ts", "virus-scan.test.ts", "requirements-v1-1-last.db.test.ts"] },
  { id: "FR-05", text: "Record total opportunity cost, other funding, shortfall and requested support.", tests: ["requirements-v1-1-rest.db.test.ts"] },
  { id: "FR-06", text: "Review, clarify, approve fully/partially, defer or decline with reasons.", tests: ["review.db.test.ts", "claims-review.db.test.ts", "second-approval.db.test.ts", "requirements-v1-1.db.test.ts"] },
  { id: "FR-07", text: "Capture provider-defined installment schedule and changes.", tests: ["requirements-v1-1-rest.db.test.ts"] },
  { id: "FR-08", text: "Allocate full, percentage or fixed support among SSDF, student and others.", tests: ["requirements-v1-1-rest.db.test.ts", "course-decisions.db.test.ts"] },
  { id: "FR-09", text: "Track conditional additional assistance as uncommitted until new sanction.", tests: ["requirements-v1-1-rest.db.test.ts"] },
  { id: "FR-10", text: "Authorize each payment; prevent overpayment and duplicate transfers.", tests: ["payments.db.test.ts", "payment-safety.db.test.ts", "payment-batches.db.test.ts"] },
  { id: "FR-11", text: "Handle cancellation, reimbursement, refund and reconciliation.", tests: ["claims.db.test.ts", "refunds-returns.db.test.ts", "payment-returns.db.test.ts", "statements.db.test.ts"] },
  { id: "FR-12", text: "Collect optional learning reflections, excluding medical cases.", tests: ["course-proof.db.test.ts", "requirements-v1-1.db.test.ts"] },
  { id: "FR-13", text: "Generate student-facing decisions and allow one reconsideration.", tests: ["appeals.db.test.ts", "notifications-sent.db.test.ts"] },
  { id: "FR-14", text: "Log balance snapshot, exceptional decisions and immutable audit events.", tests: ["requirements-v1-1.db.test.ts", "requirements-v1-1-last.db.test.ts", "audit.db.test.ts"] },
  { id: "FR-15", text: "Provide confidential referral and incident handling separate from approval.", tests: ["requirements-v1-1-rest.db.test.ts", "requirements-v1-1-last.db.test.ts"] },
  { id: "FR-16", text: "Offer de-identified reporting and restricted accounting exports.", tests: ["reports.db.test.ts", "reports.test.ts"] },
  { id: "FR-17", text: "Enforce role permissions, encryption, consent, retention and backups.", tests: ["permissions.test.ts", "routes-guarded.test.ts", "crypto.test.ts", "personal-data.db.test.ts", "privacy.db.test.ts", "retention.db.test.ts", "backups.db.test.ts"] },
  { id: "FR-18", text: "Support student acknowledgment of no-entitlement and sanction terms.", tests: ["declaration.test.ts", "claim-form.db.test.ts"] },
  { id: "AT-1", text: "A ₹1,50,000 course with four institute installments; a 60% sanction reserves ₹90,000, the student share is ₹60,000.", tests: ["requirements-v1-1-rest.db.test.ts"] },
  { id: "AT-2", text: "A proposed later reimbursement is discretionary and does not reduce available funds until approved.", tests: ["requirements-v1-1-rest.db.test.ts"] },
  { id: "AT-3", text: "Urgent medical need: apply without reflection questions or a detailed diagnosis.", tests: ["emergency.db.test.ts", "claim-form.db.test.ts"] },
  { id: "AT-4", text: "A volunteer cannot change sanction amounts or see confidential medical attachments.", tests: ["requirements-v1-1-rest.db.test.ts", "permissions.test.ts"] },
  { id: "AT-5", text: "A second transfer with the same payment reference is blocked; refunds restore cash and commitments.", tests: ["payments.db.test.ts", "refunds-returns.db.test.ts"] },
  { id: "AT-6", text: "A reconsideration preserves the original decision and logs the new disposition.", tests: ["appeals.db.test.ts"] },
  { id: "AT-7", text: "An applicant reporting distress receives support guidance without automatic funding approval.", tests: ["requirements-v1-1-rest.db.test.ts"] },
  { id: "AT-8", text: "Closed training windows block new routine submissions without cancelling existing commitments.", tests: ["requirements-v1-1.db.test.ts"] },
];

/** How many tests a test file holds (its `it(` and `it.each(` calls). */
export const countTests = (source: string): number => (source.match(/\bit(\.each\([^)]*\))?\(/g) ?? []).length;

/** The traceability matrix as markdown. `testCounts` maps a test file name to its number of tests. */
export function traceabilityMatrix(testCounts: ReadonlyMap<string, number>): string {
  const rows = REQUIREMENTS.map((r) => `| ${r.id} | ${r.text} | ${r.tests.map((f) => `\`${f}\` (${testCounts.get(f) ?? 0})`).join("<br>")} |`);
  return ["# Requirements to tests", "", "Each requirement of the functional requirements v1.1 (sections 8 and 10) and the automated tests that prove it, with how many tests each file holds. Run them with `npm test`.", "",
    "| ID | Requirement | Tests (count) |", "|---|---|---|", ...rows, ""].join("\n");
}

/** The section 4 / section 10 worked example, computed by the same split the payments use. */
export function instalmentExample(): string {
  const dates = [30_000, 40_000, 40_000, 40_000].map((r, i) => ({ dueOn: `instalment ${i + 1}`, amountPaise: rupees(r) }));
  const total = dates.reduce((s, d) => s + d.amountPaise, 0);
  const fund = Math.round((total * 60) / 100);
  const shares = fundShares(fund, dates);
  const rows = dates.map((d, i) => `| ${i + 1} | ${formatRupees(d.amountPaise)} | ${formatRupees(shares[i]!)} | ${formatRupees(d.amountPaise - shares[i]!)} |`);
  return ["# Installment worked example", "",
    `A ${formatRupees(total)} course, with the institute's four due amounts, sanctioned at 60%. The fund's share, ${formatRupees(fund)}, is set aside in full when it is approved, and split over the institute's dates in the same proportion; the student pays the rest of each. The institute's dates are never changed by the fund: a moved date is recorded beside the original. Each part is paid from a few days before its date (the \`instalment_lead_days\` rule), and the last part only after the completion certificate or learning reflection.`, "",
    "| Installment | Institute asks | Fund pays (60%) | Student pays (40%) |", "|---|---|---|---|", ...rows,
    `| Total | ${formatRupees(total)} | ${formatRupees(fund)} | ${formatRupees(total - fund)} |`, ""].join("\n");
}

export interface Screen { path: string; title: string; who: string }

/** A page's route, title and who may open it, read from its source (app/<route>/page.tsx). */
export function screenOf(route: string, source: string): Screen {
  const title = /metadata\s*=\s*\{\s*title:\s*"([^"]+)"/.exec(source)?.[1] ?? "(no title)";
  const roles = /requireStaff\(\{\s*roles:\s*\[([^\]]*)\]/.exec(source)?.[1];
  const who = /requireStudent\(/.test(source) ? "student"
    : roles !== undefined ? roles.replace(/["\s]/g, "").replace(/\.\.\.CONFIDENTIAL_ROLES/, "approver,reviewer").split(",").filter(Boolean).join(", ")
    : /requireStaff\(/.test(source) ? "any staff" : "anyone";
  return { path: `/${route}`.replace(/\/$/, "") || "/", title, who };
}

export function screensList(screens: readonly Screen[]): string {
  const sorted = [...screens].sort((a, b) => a.path.localeCompare(b.path));
  return ["# Screens", "", "Every screen of the app, who can open it, and its title. The test site is the clickable version of these wireframes: sign in with each role to walk through them.", "",
    "| Screen | Title | Who |", "|---|---|---|", ...sorted.map((s) => `| \`${s.path}\` | ${s.title} | ${s.who} |`), ""].join("\n");
}

export interface Column { table: string; column: string; type: string; nullable: boolean }
/** The schema as markdown, one table per section, from the database's own description of itself. */
export function schemaDoc(columns: readonly Column[]): string {
  const byTable = new Map<string, Column[]>();
  for (const c of columns) byTable.set(c.table, [...(byTable.get(c.table) ?? []), c]);
  const out = ["# Database schema", "", `${byTable.size} tables, read from the database itself (\`npm run signoff\`). The migrations in \`app/db/migrations\` are the source.`, ""];
  for (const [table, cols] of [...byTable].sort(([a], [b]) => a.localeCompare(b))) {
    out.push(`## ${table}`, "", "| Column | Type | Empty allowed |", "|---|---|---|", ...cols.map((c) => `| ${c.column} | ${c.type} | ${c.nullable ? "yes" : "no"} |`), "");
  }
  return out.join("\n");
}
