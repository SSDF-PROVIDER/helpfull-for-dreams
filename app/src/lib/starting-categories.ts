import type { Pool } from "pg";
import type { CategoryData } from "./categories";
import { listCategories, proposeCategoryChange } from "./categories";
import { getKeys } from "./crypto";
import type { Keys } from "./crypto";
import { rupees } from "./money";
import { assertMayInitiate } from "./two-person";

/**
 * The starting categories from the sponsors' calibration sheet (plan-v0/phase-0/cost-survey.md, "Starting categories"),
 * approved by the client on 2026-12-25. `scripts/load-categories.ts` proposes them on a new site, so a sponsor does not
 * type them in; a second sponsor still approves each one. A test keeps this list and the document's table the same.
 */
const row = (
  group: string, name: string, description: string, supportPeriod: CategoryData["supportPeriod"], min: number, typical: number, max: number,
  o: { advance?: boolean; course?: boolean; health?: boolean; emergency?: boolean } = {},
): CategoryData => ({
  name, group, description, supportPeriod, minPaise: rupees(min), typicalPaise: rupees(typical), maxPaise: rupees(max),
  claimTypes: ["reimbursement", ...(o.advance ? ["advance" as const] : []), ...(o.course ? ["staged" as const] : [])],
  health: o.health === true, emergency: o.emergency === true,
});

export const STARTING_CATEGORIES: readonly CategoryData[] = [
  row("Education", "Academic Fees", "Tuition, exam fees, re-exam fees, enrollment charges", "per_semester", 5000, 12000, 25000, { advance: true }),
  row("Education", "Study Materials", "Textbooks, notebooks, lab equipment cost, stationery", "per_semester", 1000, 2000, 4000),
  row("Education", "Tools", "Calculator, lab coat/shirt & pant, shoes and socks, drafter", "one_time", 3000, 3500, 5000),
  row("Digital", "Digital Access", "Entry-level laptop or tablet, internet recharge, USB drive", "one_time", 10000, 18000, 28000),
  row("Living", "Meals & Nutrition", "Canteen subsidies, hostel meal plan, daily meal support", "monthly", 1200, 2000, 3500),
  row("Living", "Transport", "Monthly bus pass, fuel reimbursement, commuter fare", "monthly", 400, 900, 1800),
  row("Living", "Hostel & Accommodation", "Hostel fees, PG rent, advance deposit", "monthly", 2000, 4000, 7000, { advance: true }),
  row("Health", "Health & Wellness", "Doctor consultation, pharmacy, counseling co-pay", "per_incident", 300, 1500, 4000, { health: true }),
  row("Education", "Exam-Related Costs", "UPSC/CAT/GATE/NEET application fees, exam travel, documentation", "per_incident", 500, 1500, 3500),
  row("Education", "Skill Development", "Online course fees (Coursera, NPTEL, Udemy), certification, workshops", "per_semester", 500, 3000, 8000, { course: true }),
  row("Emergency", "Emergency Relief", "Sudden family crisis, medical emergency, urgent travel", "per_incident", 2000, 7000, 15000, { advance: true, emergency: true }),
];

/**
 * The categories added by the client's Functional Requirements v1.1 (section 3), which named them but gave no amounts.
 * The amounts are suggestions the user accepted on 2026-12-26; a sponsor still approves each one and can change it later.
 */
export const V1_1_CATEGORIES: readonly CategoryData[] = [
  row("Projects", "Final-Year Project", "Components, fabrication, PCB, cloud credits, testing and the prototype demo", "per_year", 1000, 8000, 25000, { advance: true }),
  row("Career", "Internship Support", "PG or hostel, travel, food and relocation during a low- or no-stipend internship", "monthly", 2000, 6000, 12000, { advance: true }),
  row("Career", "Career Change", "Job-search stay, interview travel, relocating for a first job", "per_incident", 1000, 5000, 15000, { advance: true }),
  row("Skills", "Industry Course", "Advanced industry courses (VLSI, embedded and similar), paid on the institute's dates", "one_time", 5000, 60000, 150000, { course: true }),
];

/**
 * Proposes every starting category that is neither in the app nor already waiting for a second sponsor, as `proposedBy`
 * (a sponsor). Running it again proposes nothing twice. Returns the names proposed and the names skipped.
 */
export async function proposeStartingCategories(pool: Pool, proposedBy: string, now = new Date(), keys: Keys = getKeys()): Promise<{ proposed: string[]; skipped: string[] }> {
  await assertMayInitiate(pool, "category.change", proposedBy); // even when there is nothing left to propose
  const key = (n: string) => n.trim().toLowerCase();
  const have = new Set((await listCategories(pool, { includeRetired: true })).map((c) => key(c.name)));
  const waiting = await pool.query<{ name: string }>(
    "SELECT payload->'data'->>'name' AS name FROM two_person_actions WHERE kind = 'category.change' AND status = 'pending' AND expires_at > $1 AND payload->>'op' = 'create'", [now]);
  for (const r of waiting.rows) if (r.name) have.add(key(r.name));
  const proposed: string[] = [], skipped: string[] = [];
  const lists = [
    [STARTING_CATEGORIES, "Starting categories from the sponsors' calibration sheet, approved by the client"],
    [V1_1_CATEGORIES, "Added by the requirements v1.1; suggested amounts, change them if needed"],
  ] as const;
  for (const [list, reason] of lists) for (const data of list) {
    if (have.has(key(data.name))) { skipped.push(data.name); continue; }
    await proposeCategoryChange(pool, { proposedBy, op: "create", data, reason }, now, keys);
    proposed.push(data.name);
  }
  return { proposed, skipped };
}
