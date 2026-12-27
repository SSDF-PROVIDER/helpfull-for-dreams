import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Every page under /staff and /student that shows data must check who is signed in. This fails when a
// new page forgets, unless it is on the short list of public pages (sign-in, sign-up, set-up).
const appDir = path.join(import.meta.dirname, "..", "app");
const PUBLIC = new Set(["staff/login/page.tsx", "staff/accept/page.tsx", "student/login/page.tsx", "student/signup/page.tsx", "student/signup/fallback/page.tsx", "student/forgot/page.tsx"]);

function pages(dir: string, base = ""): string[] {
  return readdirSync(dir).flatMap((n) => {
    const full = path.join(dir, n), rel = path.join(base, n);
    return statSync(full).isDirectory() ? pages(full, rel) : n === "page.tsx" ? [rel] : [];
  });
}

describe("pages check who is signed in", () => {
  const all = pages(appDir).filter((p) => p.startsWith("staff/") || p.startsWith("student/") || p === "staff/page.tsx" || p === "student/page.tsx");
  it("finds the pages", () => expect(all.length).toBeGreaterThan(10));
  it.each(all)("%s", (file) => {
    if (PUBLIC.has(file)) return;
    const src = readFileSync(path.join(appDir, file), "utf8");
    const needed = file.startsWith("student/") ? "requireStudent(" : "requireStaff(";
    expect(src, `${file} must call ${needed}`).toContain(needed);
  });
  it("admin-only and owner-only pages name the role", () => {
    for (const f of all.filter((p) => p.startsWith("staff/admin/"))) expect(readFileSync(path.join(appDir, f), "utf8")).toContain('roles: ["admin"]');
    for (const f of all.filter((p) => p.startsWith("staff/sponsor/"))) expect(readFileSync(path.join(appDir, f), "utf8")).toContain('roles: ["sponsor"]');
    for (const f of all.filter((p) => p.startsWith("staff/owner/"))) expect(readFileSync(path.join(appDir, f), "utf8")).toContain('roles: ["owner"]');
  });
  it("the staff menu never offers admins claims, money or reports", async () => {
    const { staffNav } = await import("../components/shell");
    // Everyone may report an incident (FR-15): that link is not about the fund's reports.
    const labels = staffNav(["admin"]).filter((i) => i.href !== "/staff/incident").map((i) => i.label.toLowerCase()).join(" ");
    for (const banned of ["claim", "payment", "money", "report", "donation"]) expect(labels).not.toContain(banned);
    expect(staffNav(["admin"]).some((i) => i.href.startsWith("/staff/owner"))).toBe(false);
    expect(staffNav(["owner"]).some((i) => i.href === "/staff/owner/team")).toBe(true);
    expect(staffNav(["sponsor"]).some((i) => i.href === "/staff/sponsor/categories")).toBe(true);
    expect(staffNav(["admin", "approver"]).some((i) => i.href.startsWith("/staff/sponsor"))).toBe(false);
    expect(staffNav(["approver"]).map((i) => i.href)).toEqual(["/staff/approver", "/staff/approver/history", "/staff/approvals", "/staff/incident", "/staff/reports", "/staff/audit"]); // reports: their own activity only
  });
  it("a sponsor, and the owner who is always a sponsor, start on Money; an approver on their claims; an admin at home", async () => {
    const { roleLabel, staffNav, staffStart } = await import("../components/shell");
    expect(staffNav(["sponsor"])[0]!.href).toBe("/staff/sponsor/money");
    expect(staffNav(["owner", "sponsor"])[0]!.href).toBe("/staff/sponsor/money");
    expect(staffNav(["owner", "sponsor"]).some((i) => i.href === "/staff/owner/settings")).toBe(true);
    expect(staffStart(["owner", "sponsor"])).toBe("/staff/sponsor/money");
    expect(staffStart(["approver"])).toBe("/staff/approver");
    expect(staffStart(["admin"])).toBe("/staff");
    expect(staffStart(["admin", "approver"])).toBe("/staff"); // their admin counts are only on the home page
    expect(staffNav(["admin", "sponsor"]).some((i) => i.href === "/staff")).toBe(true);
    expect(staffNav(["approver"]).some((i) => i.href.startsWith("/staff/sponsor"))).toBe(false);
    expect(roleLabel(["owner", "sponsor"])).toBe("Owner");
    expect(roleLabel(["sponsor", "approver"])).toBe("Sponsor, Approver");
  });
});
