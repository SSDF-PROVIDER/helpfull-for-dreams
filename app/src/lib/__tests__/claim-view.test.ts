import { describe, expect, it } from "vitest";
import type { Allowance } from "../allowance";
import type { CategoryVersion } from "../categories";
import type { BlockFacts } from "../claim-checks";
import { emergencyStillOpen, toWizardCategory } from "../claim-form-view";
import { rupees } from "../money";

const category = (over: Partial<CategoryVersion> = {}): CategoryVersion => ({
  id: "v1", categoryId: "c1", version: 1, name: "Books", group: "Education", description: "", supportPeriod: "per_year", minPaise: rupees(500), typicalPaise: rupees(1500), maxPaise: rupees(3000),
  claimTypes: ["reimbursement", "advance"], health: false, emergency: false, retired: false, reason: null, createdAt: new Date(), ...over,
});
const clear: BlockFacts = { eligible: { ok: true }, overdueBill: null, overdueProof: null, unbilledAdvances: [], unfinishedCourses: [], maxUnbilledAdvances: 1, maxUnfinishedCourses: 1 };
const allowance = (left: number): Allowance => ({ maxPaise: rupees(3000), usedPaise: rupees(3000) - rupees(left), leftPaise: rupees(left), window: null });

describe("a category as the claim form shows it", () => {
  it("shows how much is left, and nothing is blocked for a student with nothing outstanding", () => {
    const c = toWizardCategory(category(), clear, allowance(1200));
    expect(c).toMatchObject({ name: "Books", maxText: "₹3,000", leftText: "₹1,200 left.", leftPaise: rupees(1200), perIncident: false, blocked: {}, course: false, emergency: false });
  });
  it("a per-incident category shows no 'left': every claim has the whole Max", () => {
    expect(toWizardCategory(category({ supportPeriod: "per_incident" }), clear, allowance(3000)).leftText).toBe("");
  });
  it("only the kinds of claim that are really blocked are marked, each with the reason", () => {
    const facts: BlockFacts = { ...clear, unbilledAdvances: [{ id: "a", ref: "SSDF-2026-000007" }] };
    const c = toWizardCategory(category(), facts, allowance(3000));
    expect(Object.keys(c.blocked)).toEqual(["advance"]);
    expect(c.blocked.advance).toContain("SSDF-2026-000007");
  });
  it("an overdue bill blocks every kind in an ordinary category, but not in an emergency category", () => {
    const facts: BlockFacts = { ...clear, overdueBill: { id: "x", ref: "SSDF-2026-000003" } };
    expect(Object.keys(toWizardCategory(category(), facts, allowance(3000)).blocked).sort()).toEqual(["advance", "reimbursement"]);
    expect(toWizardCategory(category({ emergency: true }), facts, allowance(3000)).blocked).toEqual({});
  });
  it("a course category is marked as one, and an unfinished course blocks only the course kind", () => {
    const facts: BlockFacts = { ...clear, unfinishedCourses: [{ id: "k", ref: "SSDF-2026-000009" }] };
    const c = toWizardCategory(category({ claimTypes: ["reimbursement", "staged"] }), facts, allowance(3000));
    expect(c.course).toBe(true);
    expect(Object.keys(c.blocked)).toEqual(["staged"]);
  });
  it("a student who may not claim has every kind blocked, with the reason", () => {
    const c = toWizardCategory(category(), { ...clear, eligible: { ok: false, reason: "Your account is suspended." } }, allowance(3000));
    expect(c.blocked).toEqual({ reimbursement: "Your account is suspended.", advance: "Your account is suspended." });
  });
});

describe("telling a blocked student that an emergency claim is still possible", () => {
  const overdue = [{ code: "bill_overdue" }], ineligible = [{ code: "not_eligible" }];
  it("only when there is an emergency category and the block does not stop emergencies too", () => {
    expect(emergencyStillOpen(overdue, [{ emergency: false }, { emergency: true }])).toBe(true);
    expect(emergencyStillOpen(overdue, [{ emergency: false }])).toBe(false); // no emergency category: nothing to offer
    expect(emergencyStillOpen(ineligible, [{ emergency: true }])).toBe(false); // a student who may not claim cannot make an emergency claim either
    expect(emergencyStillOpen([...overdue, ...ineligible], [{ emergency: true }])).toBe(false);
    expect(emergencyStillOpen([], [{ emergency: true }])).toBe(false); // not blocked: no need to say it
  });
});
