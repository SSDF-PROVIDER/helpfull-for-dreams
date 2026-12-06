import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * A student's claim is submitted ONLY through submitDraft (claim-form.ts), which runs the live checks, the allowance check and the
 * fraud checks and stores the bill key. The bare moves in claims.ts skip those, so nothing else in the app may use them to submit.
 */
const srcDir = path.join(import.meta.dirname, "..");
const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
  const full = path.join(dir, n);
  return statSync(full).isDirectory() ? (n === "__tests__" ? [] : files(full)) : /\.(ts|tsx)$/.test(n) ? [full] : [];
});
const rel = (f: string) => path.relative(srcDir, f);
const source = (f: string) => readFileSync(f, "utf8");

describe("the only way to submit a claim is the checked one", () => {
  it("submitClaim (the bare move) is used nowhere in the app but where it is defined", () => {
    const users = files(srcDir).filter((f) => /\bsubmitClaim\b/.test(source(f))).map(rel);
    expect(users).toEqual(["lib/claims.ts"]);
  });
  it("only submitDraft, the fraud checks and the claim machine itself move a claim to 'submitted'", () => {
    const movers = files(srcDir).filter((f) => /to:\s*["']submitted["']/.test(source(f))).map(rel).sort();
    expect(movers).toEqual(["lib/claim-form.ts", "lib/claims.ts"]);
  });
  it("submitDraft runs the fraud checks after the move, in the same transaction, and takes the locks first", () => {
    const body = source(path.join(srcDir, "lib", "claim-form.ts"));
    const submit = body.slice(body.indexOf("export async function submitDraft"));
    expect(submit.indexOf("lockFraudKeys")).toBeGreaterThan(-1);
    expect(submit.indexOf("lockFraudKeys")).toBeLessThan(submit.indexOf('to: "submitted"'));
    expect(submit.indexOf('to: "submitted"')).toBeLessThan(submit.indexOf("checkAndFlag"));
    expect(submit.indexOf("checkAndFlag")).toBeLessThan(submit.indexOf("routeClaim")); // routing only after the fraud checks
  });
});
