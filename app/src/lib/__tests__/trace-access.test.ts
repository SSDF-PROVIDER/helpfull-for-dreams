import { describe, expect, it } from "vitest";
import { istDayRange } from "../time";
import { auditRole, canTrace, findsByContact, isUuid, seesIdentity } from "../trace-access";

describe("trace access and day ranges (#78)", () => {
  it("follows the permission matrix: the full audit log opens the trace; identity and contact search are separate grants", () => {
    expect([canTrace(["sponsor"]), canTrace(["owner"]), canTrace(["approver"]), canTrace(["admin"]), canTrace(["student"])]).toEqual([true, true, false, false, false]);
    expect([seesIdentity(["sponsor"]), seesIdentity(["owner"])]).toEqual([true, false]);
    expect([findsByContact(["sponsor"]), findsByContact(["owner"])]).toEqual([true, false]);
    expect([auditRole(["approver", "owner"]), auditRole(["sponsor", "owner"]), auditRole(["admin"])]).toEqual(["owner", "sponsor", null]);
  });

  it("a day in India runs from 18:30 UTC the day before, for 24 hours; impossible dates are refused", () => {
    expect(istDayRange("2026-11-12")).toEqual({ from: new Date("2026-11-11T18:30:00Z"), to: new Date("2026-11-12T18:30:00Z") });
    for (const bad of ["2026-02-31", "2026-13-01", "12-11-2026", "2026-11-12T00:00", ""]) expect(istDayRange(bad)).toBeNull();
  });

  it("recognises a database id only in its full form", () => {
    expect(isUuid("6f1c2a5e-0b7d-4c1e-9a3f-2d4b5c6e7f80")).toBe(true);
    for (const bad of ["not-an-id", "6f1c2a5e0b7d4c1e9a3f2d4b5c6e7f80", "------------------------------------"]) expect(isUuid(bad)).toBe(false);
  });
});
