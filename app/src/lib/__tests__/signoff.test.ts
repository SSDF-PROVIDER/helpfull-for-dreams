import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { REQUIREMENTS, countTests, instalmentExample, screenOf } from "../signoff";

const DIRS = ["src/lib/__tests__", "src/components/__tests__"];
const find = (file: string) => DIRS.map((d) => join(d, file)).find((p) => existsSync(p));

describe("the founder sign-off pack (requirements v1.1, section 11)", () => {
  it("covers every functional requirement and acceptance test, each with tests that exist", () => {
    expect(REQUIREMENTS.filter((r) => r.id.startsWith("FR-")).map((r) => r.id)).toEqual(Array.from({ length: 18 }, (_, i) => `FR-${String(i + 1).padStart(2, "0")}`));
    expect(REQUIREMENTS.filter((r) => r.id.startsWith("AT-"))).toHaveLength(8);
    for (const r of REQUIREMENTS) for (const f of r.tests) {
      const path = find(f);
      expect(path, `${r.id}: ${f}`).toBeDefined();
      expect(countTests(readFileSync(path!, "utf8")), `${r.id}: ${f} has tests`).toBeGreaterThan(0);
    }
  });

  it("works the example out with the real split: Rs 90,000 for the fund, Rs 60,000 for the student", () => {
    expect(instalmentExample()).toContain("| Total | ₹1,50,000 | ₹90,000 | ₹60,000 |");
    expect(instalmentExample()).toContain("| 1 | ₹30,000 | ₹18,000 | ₹12,000 |");
  });

  it("reads who may open a screen from its page", () => {
    expect(screenOf("staff/owner/incidents", 'export const metadata = { title: "Incidents" };\nrequireStaff({ roles: ["owner"] })')).toEqual({ path: "/staff/owner/incidents", title: "Incidents", who: "owner" });
    expect(screenOf("student/incident", 'export const metadata = { title: "Report a problem" };\nawait requireStudent();')).toMatchObject({ who: "student" });
    expect(countTests('it("a", () => {}); it.each([1])("b", () => {});')).toBe(2);
  });
});
