import { describe, expect, it } from "vitest";
import { ACTIONS, MATRIX, ROLES, authorize, reliesOnApproverRole } from "../permissions";
import type { Role } from "../permissions";

describe("permission matrix (plan section 1)", () => {
  it("has one entry per row of the plan table", () => {
    // 22 from the plan, and 7 from requirements v1.1: payments.disburse (volunteers), wellbeing.handle (owners),
    // claim.open_assigned, claim.advise, claim.ask_reviewer (reviewers), incident.report, incident.handle (incidents)
    expect(ACTIONS.length).toBe(29);
  });

  // One test per matrix row, checked against every role.
  describe.each(ACTIONS)("%s", (action) => {
    const grants = MATRIX[action].grants as Partial<Record<Role, unknown>>;
    it.each(ROLES)("role %s", (role) => {
      const d = authorize([role], action);
      expect(d.allowed).toBe(role in grants);
    });
  });

  it("student-only rows are only for students", () => {
    expect(authorize(["approver"], "claim.submit_and_follow").allowed).toBe(false);
    expect(authorize(["owner"], "claim.submit_and_follow").allowed).toBe(false);
  });

  it("approvers see only the last 4 digits of the bank number, never contact or the full number", () => {
    expect(authorize(["approver"], "student.view_bank_last4")).toMatchObject({ allowed: true, scope: "limited" });
    expect(authorize(["approver"], "student.view_contact_and_full_bank").allowed).toBe(false);
    expect(authorize(["admin"], "student.view_contact_and_full_bank").allowed).toBe(false);
  });

  it("admin has no access to claims or money", () => {
    for (const a of ["claim.decide", "bill.verify", "money.record_pay_confirm", "payments.pause", "audit.view"] as const) {
      const d = authorize(["admin"], a);
      if (a === "audit.view") expect(d).toMatchObject({ allowed: true, scope: "own" });
      else expect(d.allowed).toBe(false);
    }
  });

  it("pausing needs one sponsor, resuming needs two", () => {
    expect(authorize(["sponsor"], "payments.pause")).toMatchObject({ allowed: true, twoPerson: false });
    expect(authorize(["sponsor"], "payments.resume")).toMatchObject({ allowed: true, twoPerson: true });
  });

  it("a person holding owner and sponsor gets both sets of permissions", () => {
    const roles: Role[] = ["owner", "sponsor"];
    expect(authorize(roles, "staff.create_and_settings").allowed).toBe(true);
    expect(authorize(roles, "money.record_pay_confirm").allowed).toBe(true);
    expect(authorize(["owner"], "money.record_pay_confirm").allowed).toBe(false);
  });

  it("no staff role can edit a student's contact details (only the student, with a code)", () => {
    expect(ACTIONS.filter((a) => /contact|bank/.test(a) && /edit/.test(a))).toEqual([]);
    expect(authorize(["admin", "sponsor", "owner", "approver"], "student.edit_name")).toMatchObject({ allowed: true, twoPerson: true });
    expect(authorize(["admin"], "account.recovery_review").allowed).toBe(true);
    expect(authorize(["sponsor", "owner", "approver", "student"], "account.recovery_review").allowed).toBe(false);
  });

  describe("what waits for the confidentiality agreement (#47): where the approver role changes what a person may do", () => {
    it("for an approver on their own, exactly what the approver role allows", () => {
      expect(ACTIONS.filter((a) => "approver" in MATRIX[a].grants).length).toBeGreaterThan(0);
      for (const a of ACTIONS) expect(reliesOnApproverRole(["approver"], a), a).toBe(authorize(["approver"], a).allowed);
    });
    it("a person's other role that already gives the same access does not wait; one that gives less, or needs a second person, does", () => {
      const cases: [Role[], Parameters<typeof reliesOnApproverRole>[1], boolean][] = [
        [["approver", "sponsor"], "claim.decide", true], // a sponsor needs a second person; the approver role lets them decide alone
        [["approver", "sponsor"], "bill.verify", false], // both may, in the same way
        [["approver", "sponsor"], "student.view_identity", false],
        [["approver", "sponsor"], "audit.view", false], // the sponsor's view is wider than the approver's
        [["approver", "sponsor"], "student.view_bank_last4", true], // only approvers hold it
        [["approver", "sponsor"], "money.record_pay_confirm", false], // not an approver action at all
        [["approver", "admin"], "student.view_identity", false],
        [["approver", "admin"], "student.view_bank_last4", true],
        [["approver", "student"], "student.view_identity", true], // a student sees only their own; the approver role widens it (the system never combines them, but the rule must still be right)
        [["approver", "student"], "claim.submit_and_follow", false],
      ];
      for (const [roles, action, expected] of cases) expect(reliesOnApproverRole(roles, action), `${roles.join("+")} ${action}`).toBe(expected);
    });
    it("nobody without the approver role waits for it, whatever else they hold", () => {
      for (const roles of [["student"], ["sponsor"], ["admin"], ["owner"], ["owner", "sponsor"], []] as Role[][]) for (const a of ACTIONS) expect(reliesOnApproverRole(roles, a), `${roles.join("+")} ${a}`).toBe(false);
    });
  });

  it("no roles means no access", () => {
    for (const a of ACTIONS) expect(authorize([], a).allowed).toBe(false);
  });
});
