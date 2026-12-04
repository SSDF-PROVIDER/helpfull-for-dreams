import { afterAll, describe, expect, it } from "vitest";
import { REFERENCE_KINDS, formatReference, nextReference, parseReference, referenceYear } from "../references";
import type { ReferenceKind } from "../references";
import { withTransaction } from "../tx";
import { hasDb, testPool } from "./helpers";

describe("reference formats", () => {
  it("matches the plan's examples", () => {
    expect(formatReference("claim", 2026, 123)).toBe("SSDF-2026-000123");
    expect(formatReference("payment", 2026, 981)).toBe("PAY-2026-0981");
    expect(formatReference("donation", 2026, 42)).toBe("TOP-2026-0042");
    expect(formatReference("return", 2026, 7)).toBe("RET-2026-0007");
    expect(formatReference("writeoff", 2026, 3)).toBe("WO-2026-0003");
  });
  it("keeps counting past the padding", () => {
    expect(formatReference("payment", 2026, 12345)).toBe("PAY-2026-12345");
  });
  it("parses what it formats and refuses anything else", () => {
    for (const kind of Object.keys(REFERENCE_KINDS) as ReferenceKind[]) {
      expect(parseReference(formatReference(kind, 2027, 55))).toEqual({ kind, year: 2027, seq: 55 });
    }
    expect(parseReference("ssdf-2026-000123")).toEqual({ kind: "claim", year: 2026, seq: 123 });
    for (const bad of ["", "SSDF-2026-123", "XYZ-2026-0001", "PAY-26-0001", "PAY-2026-", "PAY2026-0001"]) expect(parseReference(bad)).toBeNull();
  });
  it("uses the Indian calendar year, not UTC", () => {
    expect(referenceYear(new Date("2026-12-31T18:00:00Z"))).toBe(2026); // 23:30 IST
    expect(referenceYear(new Date("2026-12-31T19:00:00Z"))).toBe(2027); // 00:30 IST on 1 Jan
    expect(referenceYear(new Date("2027-01-01T00:00:00Z"))).toBe(2027);
  });
});

describe.skipIf(!hasDb)("reference numbers (#25)", () => {
  const db = testPool();
  // Years far in the future, different on every run, so earlier runs on the same database cannot interfere.
  const base = 3000 + Math.floor(Math.random() * 5000);
  const at = (offset: number) => new Date(Date.UTC(base + offset, 5, 1));
  afterAll(() => db.end());
  const take = (kind: ReferenceKind, now = new Date()) => withTransaction(db, (c) => nextReference(c, kind, now));
  const seq = (r: string) => parseReference(r)!.seq;

  it("counts up one at a time, separately for each kind and year", async () => {
    const y1 = at(0), y2 = at(1);
    const a = await take("claim", y1), b = await take("claim", y1);
    expect(seq(b)).toBe(seq(a) + 1);
    expect(a).toBe(`SSDF-${base}-000001`);
    expect(await take("claim", y2)).toBe(`SSDF-${base + 1}-000001`);
    expect(await take("payment", y1)).toBe(`PAY-${base}-0001`);
    expect(await take("donation", y1)).toBe(`TOP-${base}-0001`);
  });

  it("concurrent requests never produce a duplicate", async () => {
    const refs = await Promise.all(Array.from({ length: 60 }, () => take("return", at(2))));
    expect(new Set(refs).size).toBe(60);
    const seqs = refs.map(seq).sort((x, y) => x - y);
    expect(seqs).toEqual(Array.from({ length: 60 }, (_, i) => i + 1)); // no gaps, no repeats
  });

  it("a counter can never go down or be removed, so a number is never reused", async () => {
    await take("writeoff", at(3));
    await expect(db.query("UPDATE reference_counters SET last_value = 0 WHERE kind = 'writeoff' AND year = $1", [base + 3])).rejects.toThrow(/only increase/);
    await expect(db.query("DELETE FROM reference_counters WHERE kind = 'writeoff' AND year = $1", [base + 3])).rejects.toThrow(/cannot be deleted/);
  });

  it("a number taken in a transaction that rolls back was never seen, and is taken again", async () => {
    const t = at(4);
    await expect(withTransaction(db, async (c) => { await nextReference(c, "claim", t); throw new Error("boom"); })).rejects.toThrow("boom");
    expect(await take("claim", t)).toBe(`SSDF-${base + 4}-000001`);
  });
});
