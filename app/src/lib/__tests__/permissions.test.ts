import { describe, expect, it } from "vitest";
import { ACTIONS, MATRIX, ROLES, authorize } from "../permissions";
import type { Role } from "../permissions";

describe("permission matrix (plan section 1)", () => {
  it("has one entry per row of the plan table", () => {
    expect(ACTIONS.length).toBe(22);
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

  it("no roles means no access", () => {
    for (const a of ACTIONS) expect(authorize([], a).allowed).toBe(false);
  });
});
