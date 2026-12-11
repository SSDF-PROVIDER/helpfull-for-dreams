import { describe, expect, it } from "vitest";
import { csvCell, toCsv } from "../csv";
import { latestSlot, monthlyOn, slotsAfter } from "../jobs";
import { reportAccess, reportRole } from "../report-access";
import { MAX_PERIOD_DAYS, lastDays, matchFifo, monthLabel, monthPeriod, paymentUses, periodOf, previousIstMonth } from "../reports";
import type { ClaimMove, Source, Use } from "../reports";
import { z } from "./helpers";

const src = (key: string, at: string, amountPaise: number, donor: string | null = key): Source => ({ key, donorPersonId: donor, label: key, at: z(at), amountPaise });
const use = (key: string, at: string, amountPaise: number): Use => ({ key, at: z(at), amountPaise, claim: { id: key, studentPersonId: `s-${key}`, categoryName: "Books" } });

describe("first-in, first-out matching (#77)", () => {
  it("the oldest money in pays for the oldest money out, splitting across donations", () => {
    const r = matchFifo(
      [src("B", "2026-02-01T00:00:00Z", 500), src("A", "2026-01-01T00:00:00Z", 300)],
      [use("y", "2026-03-02T00:00:00Z", 200), use("x", "2026-03-01T00:00:00Z", 400)],
    );
    expect(r).toEqual({ unfundedPaise: 0, allocations: [
      { sourceKey: "A", useKey: "x", amountPaise: 300 }, { sourceKey: "B", useKey: "x", amountPaise: 100 }, { sourceKey: "B", useKey: "y", amountPaise: 200 },
    ] });
  });
  it("a source or use of zero or less takes no part, and what nothing could pay for is reported", () => {
    const r = matchFifo([src("A", "2026-01-01T00:00:00Z", 100), src("R", "2026-01-02T00:00:00Z", 0)], [use("x", "2026-02-01T00:00:00Z", 150), use("back", "2026-02-02T00:00:00Z", -50)]);
    expect(r).toEqual({ unfundedPaise: 50, allocations: [{ sourceKey: "A", useKey: "x", amountPaise: 100 }] });
  });
  it("the same moment is ordered by key, so the report reads the same every time", () => {
    const at = "2026-01-01T00:00:00Z";
    const a = matchFifo([src("b", at, 1), src("a", at, 1)], [use("u", at, 1)]);
    const b = matchFifo([src("a", at, 1), src("b", at, 1)], [use("u", at, 1)]);
    expect(a).toEqual(b);
    expect(a.allocations[0]!.sourceKey).toBe("a");
  });
  it("what was given equals what was used plus what is left, for any order", () => {
    const sources = [src("A", "2026-01-03T00:00:00Z", 700), src("B", "2026-01-01T00:00:00Z", 250), src("C", "2026-01-02T00:00:00Z", 50)];
    const uses = [use("x", "2026-01-05T00:00:00Z", 333), use("y", "2026-01-04T00:00:00Z", 444)];
    const { allocations, unfundedPaise } = matchFifo(sources, uses);
    expect(unfundedPaise).toBe(0);
    expect(allocations.reduce((s, a) => s + a.amountPaise, 0)).toBe(777);
    for (const s of sources) expect(allocations.filter((a) => a.sourceKey === s.key).reduce((t, a) => t + a.amountPaise, 0)).toBeLessThanOrEqual(s.amountPaise);
  });
});

describe("payments of a claim", () => {
  const mv = (key: string, at: string, amountPaise: number): ClaimMove => ({ key, claimId: "c1", studentPersonId: "s1", categoryName: "Course", at: z(at), amountPaise });
  it("each part counts on the day it was paid (the second part of a course, months later)", () => {
    const { uses } = paymentUses([mv("p2", "2026-06-01T00:00:00Z", 400), mv("p1", "2026-02-01T00:00:00Z", 600)]);
    expect(uses.map((u) => [u.key, u.at, u.amountPaise])).toEqual([["p1", z("2026-02-01T00:00:00Z"), 600], ["p2", z("2026-06-01T00:00:00Z"), 400]]);
  });
  it("money sent back comes off the latest payment first; more than was paid is reported", () => {
    const paid = [mv("p1", "2026-02-01T00:00:00Z", 600), mv("p2", "2026-06-01T00:00:00Z", 400)];
    expect(paymentUses([...paid, mv("r", "2026-07-01T00:00:00Z", -500)])).toMatchObject({ unplacedPaise: 0, uses: [{ key: "p1", amountPaise: 500 }] });
    expect(paymentUses([...paid, mv("r", "2026-07-01T00:00:00Z", -1001)])).toEqual({ unplacedPaise: 1, uses: [] });
  });
});

describe("report periods", () => {
  it("dates are India days, both ends included", () => {
    expect(periodOf("2026-11-01", "2026-11-30")).toEqual({ from: z("2026-10-31T18:30:00Z"), to: z("2026-11-30T18:30:00Z"), fromDate: "2026-11-01", toDate: "2026-11-30" });
    expect(monthPeriod("2026-02")).toMatchObject({ fromDate: "2026-02-01", toDate: "2026-02-28" });
    expect(monthPeriod("2028-02")).toMatchObject({ toDate: "2028-02-29" });
  });
  it("refuses dates that are not real, backwards, or too long", () => {
    for (const [a, b] of [["2026-02-30", "2026-03-01"], ["2026-03-02", "2026-03-01"], ["2020-01-01", "2026-01-01"], ["x", "y"]]) {
      expect(() => periodOf(a!, b!), `${a} ${b}`).toThrow();
    }
    expect(() => monthPeriod("2026-13")).toThrow();
    expect(MAX_PERIOD_DAYS).toBeGreaterThan(366);
  });
  it("the last seven days end yesterday (India time); last month crosses the year", () => {
    expect(lastDays(z("2026-12-08T20:00:00Z"), 7)).toMatchObject({ fromDate: "2026-12-02", toDate: "2026-12-08" }); // 9 Dec, 01:30 in India
    expect(monthLabel("2026-11")).toBe("November 2026");
    expect(previousIstMonth(z("2027-01-01T00:00:00Z"))).toBe("2026-12");
    expect(previousIstMonth(z("2026-12-31T19:00:00Z"))).toBe("2026-12"); // already 1 January in India
  });
});

describe("CSV files", () => {
  it("a value a spreadsheet would run as a formula is written as text; commas, quotes and line breaks are safe", () => {
    expect(csvCell("=HYPERLINK(\"x\")")).toBe(`"'=HYPERLINK(""x"")"`);
    for (const v of ["+1", "-2", "@cmd"]) expect(csvCell(v)).toBe(`'${v}`);
    expect(csvCell("Books, fees\nand more")).toBe(`"Books, fees and more"`);
    expect(csvCell(-12)).toBe("-12"); // numbers are numbers
    expect(csvCell(null)).toBe("");
    expect(toCsv(["a", "b"], [[1, "x"]])).toBe("a,b\r\n1,x\r\n");
  });
});

describe("monthly job schedule", () => {
  it("runs once a month on its day, India time", () => {
    const s = monthlyOn(1, "08:00");
    expect(latestSlot(s, z("2026-12-10T00:00:00Z"))).toEqual(z("2026-12-01T02:30:00Z"));
    expect(latestSlot(s, z("2026-12-01T02:29:00Z"))).toEqual(z("2026-11-01T02:30:00Z")); // before 8 AM on the 1st: last month's
    expect(latestSlot(s, z("2027-01-01T02:30:00Z"))).toEqual(z("2027-01-01T02:30:00Z"));
    expect(slotsAfter(s, z("2026-09-15T00:00:00Z"), z("2026-12-10T00:00:00Z"))).toEqual([z("2026-10-01T02:30:00Z"), z("2026-11-01T02:30:00Z"), z("2026-12-01T02:30:00Z")]);
  });
  it("a day every month has, and a real time", () => {
    expect(() => monthlyOn(29, "08:00")).toThrow();
    expect(() => monthlyOn(0, "08:00")).toThrow();
    expect(() => monthlyOn(1, "25:00")).toThrow();
  });
});

describe("who sees the reports (matrix row: full audit log, reports)", () => {
  it("sponsors and owners all; an approver their own row; admins and students none", () => {
    expect(reportAccess(["sponsor"])).toBe("all");
    expect(reportAccess(["owner"])).toBe("all");
    expect(reportAccess(["approver"])).toBe("own");
    expect(reportAccess(["approver", "sponsor"])).toBe("all");
    expect(reportAccess(["admin"])).toBeNull();
    expect(reportAccess(["student"])).toBeNull();
    expect(reportRole(["approver", "owner"])).toBe("owner");
    expect(reportRole(["approver"])).toBe("approver");
  });
});
