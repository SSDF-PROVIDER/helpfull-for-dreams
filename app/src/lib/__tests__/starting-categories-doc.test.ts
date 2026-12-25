import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { CategoryData } from "../categories";
import { categoryProblems } from "../categories";
import { rupees } from "../money";
import { STARTING_CATEGORIES } from "../starting-categories";
import type { ClaimType, SupportPeriod } from "../domain";

/** The sponsors' starting categories (Phase 0, #12) must be enterable in the app exactly as written. */
const docPath = path.join(import.meta.dirname, "..", "..", "..", "..", "plan-v0", "phase-0", "cost-survey.md");

const PERIODS: Record<string, SupportPeriod> = { monthly: "monthly", "per semester": "per_semester", "per year": "per_year", "one time": "one_time", "per incident": "per_incident" };
const yes = (v: string) => v.trim().toLowerCase() === "yes";
const rupeeCell = (v: string) => rupees(Number(v.replace(/[₹,\s]/g, "")));

function startingCategories(): { data: CategoryData; cells: string[] }[] {
  const doc = readFileSync(docPath, "utf8");
  const start = doc.indexOf("## Starting categories");
  const end = doc.indexOf("### Things the sponsors should look at");
  return doc.slice(start, end).split("\n").filter((l) => l.startsWith("| ")).map((l) => l.split("|").slice(1, -1).map((c) => c.trim()))
    .filter((c) => c.length === 12 && c[0] !== "Group" && !/^-+$/.test(c[0]!))
    .map((c) => {
      const [group, name, description, period, min, typical, max, advance, course, health, emergency] = c as [string, string, string, string, string, string, string, string, string, string, string];
      const claimTypes: ClaimType[] = ["reimbursement", ...(yes(advance) ? ["advance" as const] : []), ...(yes(course) ? ["staged" as const] : [])];
      return {
        cells: c,
        data: { name, group, description, supportPeriod: PERIODS[period.toLowerCase()]!, minPaise: rupeeCell(min), typicalPaise: rupeeCell(typical), maxPaise: rupeeCell(max), claimTypes, health: yes(health), emergency: yes(emergency) },
      };
    });
}

// Skipped only where the repository root is not available (a run with just app/ mounted); in CI a missing document fails.
describe.skipIf(!existsSync(docPath) && !process.env.CI)("the starting categories in the cost survey document (#12)", () => {
  const rows = startingCategories();
  it("has categories to check (so a broken table cannot pass by being empty)", () => {
    expect(rows.length).toBeGreaterThanOrEqual(1);
  });
  it("every period is one the app accepts, so nothing was mis-typed", () => {
    for (const r of rows) expect(Object.keys(PERIODS), r.data.name).toContain(r.cells[3]!.toLowerCase());
  });
  it("every row passes the app's own category rules (what the Categories screen would refuse is caught here)", () => {
    for (const r of rows) expect(categoryProblems(r.data), r.data.name).toEqual([]);
  });
  it("the list the load-categories command proposes is this table, row for row", () => {
    expect(STARTING_CATEGORIES).toEqual(rows.map((r) => r.data));
  });
  it("no two categories share a name", () => {
    const names = rows.map((r) => r.data.name.toLowerCase());
    expect(new Set(names).size).toBe(names.length);
  });
});
