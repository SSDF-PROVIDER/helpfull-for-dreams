import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Plan section 11: every endpoint checks the user's role. This test fails when a
// new API route is added without withPermission(...), unless it is listed here as public.
const PUBLIC_ROUTES = new Set([
  "health/route.ts",
  "health/worker/route.ts", // for the uptime monitor; says only whether the job worker runs (#80)
  "auth/staff/login/route.ts",
  "auth/staff/invite/accept/route.ts",
  "auth/staff/invite/confirm/route.ts",
  "auth/student/signup/start/route.ts",
  "auth/student/signup/verify/route.ts",
  "auth/student/login/route.ts",
  "auth/student/forgot/start/route.ts",
  "auth/student/forgot/reset/route.ts",
  "auth/student/fallback/start/route.ts",
  "auth/student/fallback/verify/route.ts",
  "auth/student/fallback/status/route.ts",
  "auth/student/fallback/resubmit/route.ts",
  "auth/student/recovery/request/route.ts",
  "account/contact/report/route.ts",
]);
const apiDir = path.join(import.meta.dirname, "..", "..", "app", "api");

function routeFiles(dir: string, base = ""): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    const rel = path.join(base, name);
    return statSync(full).isDirectory() ? routeFiles(full, rel) : name === "route.ts" ? [rel] : [];
  });
}

describe("API routes", () => {
  const files = routeFiles(apiDir);
  it("finds the routes", () => expect(files.length).toBeGreaterThan(0));
  it.each(files)("%s checks the caller's role or is explicitly public", (file) => {
    if (PUBLIC_ROUTES.has(file)) return;
    const src = readFileSync(path.join(apiDir, file), "utf8");
    expect(src.includes("withPermission(") || src.includes("withSession(")).toBe(true);
  });
});
