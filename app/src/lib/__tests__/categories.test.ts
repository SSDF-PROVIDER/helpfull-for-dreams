import { describe, expect, it } from "vitest";
import { CATEGORY_LIMITS, categoryProblems } from "../categories";
import type { CategoryData } from "../categories";
import { rupees } from "../money";

const valid: CategoryData = {
  name: "Books", group: "Education", description: "Textbooks and notes", supportPeriod: "per_year",
  minPaise: rupees(500), typicalPaise: rupees(1500), maxPaise: rupees(3000), claimTypes: ["reimbursement"], health: false, emergency: false,
};
const without = (...keys: (keyof CategoryData)[]) => Object.fromEntries(Object.entries(valid).filter(([k]) => !keys.includes(k as keyof CategoryData))) as Partial<CategoryData>;
const L = CATEGORY_LIMITS;

describe("category rules (checked before anything is saved)", () => {
  it("a good category has no problems, with or without a description", () => {
    expect(categoryProblems(valid)).toEqual([]);
    expect(categoryProblems({ ...valid, description: "" })).toEqual([]);
    expect(categoryProblems({ ...valid, claimTypes: ["reimbursement", "advance"], health: true })).toEqual([]);
  });
  it("every field is required", () => {
    for (const key of ["name", "group", "supportPeriod", "minPaise", "typicalPaise", "maxPaise", "claimTypes", "health", "emergency"] as const) {
      expect(categoryProblems(without(key)).length, key).toBeGreaterThan(0);
    }
  });
  it("names and groups have a length range, counted without spaces at the ends", () => {
    expect(categoryProblems({ ...valid, name: " a " })).not.toEqual([]);
    expect(categoryProblems({ ...valid, name: "x".repeat(L.nameMax + 1) })).not.toEqual([]);
    expect(categoryProblems({ ...valid, name: "x".repeat(L.nameMax) })).toEqual([]);
    expect(categoryProblems({ ...valid, group: "g".repeat(L.groupMax + 1) })).not.toEqual([]);
    expect(categoryProblems({ ...valid, description: "d".repeat(L.descriptionMax + 1) })).not.toEqual([]);
  });
  it("only the five support periods", () => {
    expect(categoryProblems({ ...valid, supportPeriod: "weekly" as never })).not.toEqual([]);
  });
  it("Min, Typical and Max are whole paise, in order, and inside the allowed range", () => {
    expect(categoryProblems({ ...valid, minPaise: 150.5 })).not.toEqual([]);
    expect(categoryProblems({ ...valid, minPaise: rupees(2000) })).toContain("Min, Typical and Max must go up in that order");
    expect(categoryProblems({ ...valid, typicalPaise: rupees(4000) })).toContain("Min, Typical and Max must go up in that order");
    expect(categoryProblems({ ...valid, minPaise: 0 })).not.toEqual([]);
    expect(categoryProblems({ ...valid, maxPaise: L.maxPaiseCeiling + 1 })).not.toEqual([]);
    expect(categoryProblems({ ...valid, minPaise: rupees(1000), typicalPaise: rupees(1000), maxPaise: rupees(1000) })).toEqual([]); // all equal is fine
  });
  it("reimbursement is always allowed, nothing unknown, nothing twice", () => {
    expect(categoryProblems({ ...valid, claimTypes: ["advance"] })).not.toEqual([]);
    expect(categoryProblems({ ...valid, claimTypes: [] })).not.toEqual([]);
    expect(categoryProblems({ ...valid, claimTypes: ["reimbursement", "cash" as never] })).not.toEqual([]);
    expect(categoryProblems({ ...valid, claimTypes: ["reimbursement", "reimbursement"] })).not.toEqual([]);
  });
  it("an emergency category is never paid in stages", () => {
    expect(categoryProblems({ ...valid, emergency: true, claimTypes: ["reimbursement", "staged"] })).toContain("an emergency category cannot be paid in stages");
    expect(categoryProblems({ ...valid, emergency: true, claimTypes: ["reimbursement", "advance"] })).toEqual([]);
    expect(categoryProblems({ ...valid, emergency: false, claimTypes: ["reimbursement", "staged"] })).toEqual([]);
  });
});
