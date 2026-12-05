import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ADVISORY_LOCKS } from "../locks";

const srcDir = path.join(import.meta.dirname, "..", "..");
const sources = (dir: string): string[] => readdirSync(dir).flatMap((n) => {
  const full = path.join(dir, n);
  return statSync(full).isDirectory() ? (n === "__tests__" ? [] : sources(full)) : /\.(ts|tsx)$/.test(n) ? [full] : [];
});

describe("advisory locks", () => {
  it("every lock has its own number, so two kinds of change never wait for each other by accident", () => {
    const numbers = Object.values(ADVISORY_LOCKS);
    expect(new Set(numbers).size).toBe(numbers.length);
    for (const n of numbers) expect(Number.isSafeInteger(n) && n > 0).toBe(true);
  });
  it("no code asks for a lock with a number written in place: all go through the list", () => {
    const offenders = sources(srcDir).filter((f) => /pg_advisory_(xact_)?lock\(\s*[\d_]+\s*\)/.test(readFileSync(f, "utf8")));
    expect(offenders.map((f) => path.relative(srcDir, f))).toEqual([]);
  });
  it("every lock in the list is used somewhere (no leftovers)", () => {
    const text = sources(srcDir).filter((f) => !f.endsWith("locks.ts")).map((f) => readFileSync(f, "utf8")).join("\n");
    for (const name of Object.keys(ADVISORY_LOCKS)) expect(text, name).toContain(`ADVISORY_LOCKS.${name}`);
  });
});
