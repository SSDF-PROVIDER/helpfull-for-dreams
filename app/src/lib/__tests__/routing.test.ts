import { describe, expect, it } from "vitest";
import { ROUTING_REASONS } from "../domain";
import { ROUTING_WORDS, decideRoute, needsSecondApproval, routeRulesOf } from "../routing";
import type { RouteInput, RouteRules } from "../routing";
import { DEFAULTS, SETTINGS } from "../settings";
import { rupees } from "../money";

/** The plan's numbers, spelled out here on purpose: these tests state the rules, the code reads them from the settings. */
const rules: RouteRules = { autoApproveMaxPaise: rupees(10_000), autoApprovalsPerMonth: 2, advanceAutoBasis: "category_min", secondApprovalThresholdPaise: rupees(10_000) };
const category = { typicalPaise: rupees(1500), minPaise: rupees(500), emergency: false, course: false };
const base: RouteInput = { claimType: "reimbursement", amountPaise: rupees(1000), category, bill: "clean", flagged: false, autosThisMonth: 0 };
const route = (over: Partial<RouteInput> = {}, r: Partial<RouteRules> = {}) => decideRoute({ ...base, ...over }, { ...rules, ...r });

describe("automatic approval of a reimbursement", () => {
  it("is automatic when it is within Typical and the automatic limit, the bill is attached, and the student has had fewer than 2 this month", () => {
    expect(route()).toEqual({ route: "auto", reasons: ["auto_reimbursement"], secondApproval: false });
  });
  it("the Typical is the edge: exactly Typical is automatic, one paise more goes to a person", () => {
    expect(route({ amountPaise: rupees(1500) }).route).toBe("auto");
    expect(route({ amountPaise: rupees(1500) + 1 })).toMatchObject({ route: "approver", reasons: ["over_typical"] });
  });
  it("the automatic limit (10,000 rupees) is a second edge, when Typical is higher than it", () => {
    const big = { ...category, typicalPaise: rupees(50_000) };
    expect(route({ category: big, amountPaise: rupees(10_000) }).route).toBe("auto");
    expect(route({ category: big, amountPaise: rupees(10_000) + 1 })).toMatchObject({ route: "approver", reasons: ["over_auto_limit", "needs_second_approval"] }); // also above the second-approval limit, which is the same 10,000 by default
    expect(route({ category: big, amountPaise: rupees(10_000) + 1, bill: "clean" }).secondApproval).toBe(true);
  });
  it("above both, both reasons are given", () => {
    expect(route({ amountPaise: rupees(12_000) }).reasons).toEqual(["over_typical", "over_auto_limit", "needs_second_approval"]);
  });
  it("a bill still waiting for its virus check does not count: it goes to a person, with its own reason", () => {
    expect(route({ bill: "pending" })).toMatchObject({ route: "approver", reasons: ["bill_not_checked"] });
    expect(route({ bill: "pending", amountPaise: rupees(2000) }).reasons).toEqual(["over_typical", "bill_not_checked"]);
  });
  it("an advance needs no bill, so a bill that is not checked changes nothing for it", () => {
    expect(route({ claimType: "advance", amountPaise: rupees(100), bill: "pending" }).route).toBe("auto");
  });
  it("without the bill it goes to a person", () => expect(route({ bill: "none" })).toMatchObject({ route: "approver", reasons: ["no_documents"] }));
});

describe("automatic approval of an advance", () => {
  const advance = (over: Partial<RouteInput> = {}) => route({ claimType: "advance", ...over });
  it("is automatic up to the category's Min, and it needs no bill (that comes later)", () => {
    expect(advance({ amountPaise: rupees(500), bill: "none" })).toEqual({ route: "auto", reasons: ["auto_advance"], secondApproval: false });
    expect(advance({ amountPaise: rupees(100) }).route).toBe("auto");
  });
  it("the Min is the edge: one paise above goes to a person (Typical does not matter for an advance)", () => {
    expect(advance({ amountPaise: rupees(500) + 1 })).toMatchObject({ route: "approver", reasons: ["advance_over_min"] });
    expect(advance({ amountPaise: rupees(1000) }).route).toBe("approver"); // below Typical, above Min
  });
  it("when the rules say advances are not automatic, none is", () => {
    expect(route({ claimType: "advance", amountPaise: rupees(100) }, { advanceAutoBasis: "off" })).toMatchObject({ route: "approver", reasons: ["advance_auto_off"] });
  });
});

describe("the monthly limit", () => {
  it("the first and second automatic approvals of the month go through; the third goes to a person", () => {
    expect(route({ autosThisMonth: 0 }).route).toBe("auto");
    expect(route({ autosThisMonth: 1 }).route).toBe("auto");
    expect(route({ autosThisMonth: 2 })).toMatchObject({ route: "approver", reasons: ["monthly_limit"] });
    expect(route({ autosThisMonth: 9 }).route).toBe("approver");
  });
  it("it follows the setting: with a limit of 1 the second goes to a person, with 0 none is automatic, with 3 the third is automatic", () => {
    expect(route({ autosThisMonth: 1 }, { autoApprovalsPerMonth: 1 }).route).toBe("approver");
    expect(route({}, { autoApprovalsPerMonth: 0 }).route).toBe("approver");
    expect(route({ autosThisMonth: 2 }, { autoApprovalsPerMonth: 3 }).route).toBe("auto");
  });
  it("is reported together with any other reason", () => {
    expect(route({ autosThisMonth: 2, amountPaise: rupees(2000) }).reasons).toEqual(["over_typical", "monthly_limit"]);
  });
  it("a claim that is not eligible anyway is not blamed on the month", () => {
    expect(route({ flagged: true, autosThisMonth: 5 }).reasons).toEqual(["flagged"]);
  });
});

describe("never automatic", () => {
  const tiny = { amountPaise: rupees(1) };
  it("a flagged claim (a fraud match, or a flagged student) goes to an approver, however small", () => {
    expect(route({ ...tiny, flagged: true })).toEqual({ route: "approver", reasons: ["flagged"], secondApproval: false });
    expect(route({ claimType: "advance", amountPaise: rupees(1), flagged: true }).route).toBe("approver");
  });
  it("an emergency goes to an approver, however small", () => {
    expect(route({ ...tiny, category: { ...category, emergency: true } })).toMatchObject({ route: "approver", reasons: ["emergency"] });
    expect(route({ claimType: "advance", amountPaise: rupees(1), category: { ...category, emergency: true } }).route).toBe("approver");
  });
  it("a course goes to a SPONSOR, not an approver: the staged kind, and also a reimbursement in a course category", () => {
    expect(route({ claimType: "staged", amountPaise: rupees(1) })).toMatchObject({ route: "sponsor", reasons: ["course"] });
    expect(route({ ...tiny, category: { ...category, course: true } })).toMatchObject({ route: "sponsor", reasons: ["course"] });
    expect(route({ claimType: "advance", amountPaise: rupees(1), category: { ...category, course: true } }).route).toBe("sponsor");
  });
  it("a flagged course still goes to a sponsor; a flagged emergency to an approver; all reasons are listed", () => {
    expect(route({ claimType: "staged", flagged: true })).toMatchObject({ route: "sponsor", reasons: ["flagged", "course"] });
    expect(route({ flagged: true, category: { ...category, emergency: true } })).toMatchObject({ route: "approver", reasons: ["flagged", "emergency"] });
  });
});

describe("the second approval limit", () => {
  it("is above 10,000 rupees on the amount; exactly the limit does not need one", () => {
    expect(needsSecondApproval(rupees(10_000), rules)).toBe(false);
    expect(needsSecondApproval(rupees(10_000) + 1, rules)).toBe(true);
    expect(needsSecondApproval(rupees(1), rules)).toBe(false);
  });
  it("is noted on the decision for the amount asked for (courses too: then a second sponsor)", () => {
    expect(route({ amountPaise: rupees(10_001) }).secondApproval).toBe(true);
    expect(route({ claimType: "staged", amountPaise: rupees(10_001) })).toMatchObject({ route: "sponsor", secondApproval: true });
    expect(route({ claimType: "staged", amountPaise: rupees(10_000) }).secondApproval).toBe(false);
  });
  it("follows the setting", () => {
    expect(route({ amountPaise: rupees(6000) }, { secondApprovalThresholdPaise: rupees(5000) }).secondApproval).toBe(true);
  });
  it("a claim that needs a second approver is never automatic, even if the automatic limit is higher (they are separate settings)", () => {
    const high = { ...category, typicalPaise: rupees(50_000) };
    expect(route({ category: high, amountPaise: rupees(8000) }, { secondApprovalThresholdPaise: rupees(5000) })).toEqual({ route: "approver", reasons: ["needs_second_approval"], secondApproval: true });
    expect(route({ category: high, amountPaise: rupees(5000) }, { secondApprovalThresholdPaise: rupees(5000) }).route).toBe("auto"); // exactly the limit needs none
    expect(route({ claimType: "advance", amountPaise: rupees(500), category: { ...category, minPaise: rupees(9000) } }, { secondApprovalThresholdPaise: rupees(400) }).reasons).toEqual(["needs_second_approval"]);
  });
  it("no automatic decision ever carries a second approval (the database refuses it too)", () => {
    for (const amount of [1, rupees(500), rupees(1500), rupees(9999), rupees(10_000)]) {
      const d = route({ amountPaise: amount, category: { ...category, typicalPaise: rupees(50_000) } });
      if (d.route === "auto") expect(d.secondApproval).toBe(false);
    }
  });
});

describe("the numbers come from the rules, not from the code", () => {
  it("every number routing uses is a setting that can be changed", () => {
    for (const key of ["auto_approve_max_paise", "auto_approvals_per_month", "advance_auto_approve_basis", "two_approver_threshold_paise"] as const) expect(SETTINGS[key], key).toBeTruthy();
  });
  it("the plan's defaults are 10,000 rupees, 2 a month, advances up to the Min, and a second approver above 10,000", () => {
    expect(routeRulesOf(DEFAULTS)).toEqual(rules);
  });
  it("different settings give a different decision on the same claim", () => {
    const raised = routeRulesOf({ ...DEFAULTS, auto_approvals_per_month: 5, auto_approve_max_paise: rupees(20_000) });
    expect(decideRoute({ ...base, autosThisMonth: 3 }, rules).route).toBe("approver");
    expect(decideRoute({ ...base, autosThisMonth: 3 }, raised).route).toBe("auto");
  });
});

describe("the reasons", () => {
  it("every reason has words for the approver, and only known reasons are ever given", () => {
    for (const r of ROUTING_REASONS) expect(ROUTING_WORDS[r].length, r).toBeGreaterThan(10);
    expect(Object.keys(ROUTING_WORDS).sort()).toEqual([...ROUTING_REASONS].sort());
  });
  it("an automatic approval always says which rule it passed; a person-route always says why", () => {
    for (const input of [base, { ...base, claimType: "advance" as const, amountPaise: rupees(100) }, { ...base, flagged: true }, { ...base, amountPaise: rupees(9000) }]) {
      const d = decideRoute(input, rules);
      expect(d.reasons.length).toBeGreaterThan(0);
      for (const r of d.reasons) expect(ROUTING_REASONS).toContain(r);
      expect(d.route === "auto").toBe(d.reasons.every((r) => r.startsWith("auto_")));
    }
  });
});
