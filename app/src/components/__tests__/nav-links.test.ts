import { describe, expect, it } from "vitest";
import { currentHref } from "../client/nav-links";

describe("which menu entry is the current page", () => {
  const items = [{ href: "/staff", label: "Home" }, { href: "/staff/approver", label: "My claims" }, { href: "/staff/approver/history", label: "All my claims" }];
  it("marks the most specific match only", () => {
    expect(currentHref("/staff/approver/history", items)).toBe("/staff/approver/history");
    expect(currentHref("/staff/approver/history/abc", items)).toBe("/staff/approver/history");
    expect(currentHref("/staff/approver/claims/abc", items)).toBe("/staff/approver");
    expect(currentHref("/staff", items)).toBe("/staff");
    expect(currentHref("/staff/reports", items)).toBeUndefined();
  });
});
