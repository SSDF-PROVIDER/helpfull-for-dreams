import { describe, expect, it } from "vitest";
import { COUNTED_STATUSES, RELEASED_STATUSES, periodWindow } from "../allowance";
import { CLAIM_STATUSES } from "../claim-status";
import { SUPPORT_PERIODS } from "../domain";
import { IST_OFFSET_MS } from "../time";

/** An instant given as India time: ist("2026-06-01T00:00") is midnight at the start of 1 June in India. */
const ist = (s: string) => new Date(new Date(`${s}:00Z`).getTime() - IST_OFFSET_MS);
const win = (period: Parameters<typeof periodWindow>[0], at: string, startMonth = 6) => { const w = periodWindow(period, ist(at), startMonth); return w && { from: w.from, to: w.to }; };

describe("which money counts", () => {
  it("every claim status is either counted or released, never both and never neither", () => {
    for (const s of CLAIM_STATUSES) expect(COUNTED_STATUSES.includes(s) !== (RELEASED_STATUSES as readonly string[]).includes(s), s).toBe(true);
  });
  it("money is released when a claim is rejected, cancelled, expired or returned (and a draft was never counted); everything else counts", () => {
    expect([...RELEASED_STATUSES].sort()).toEqual(["cancelled", "draft", "expired", "rejected", "returned"]);
    for (const s of ["submitted", "approved", "waiting_for_funds", "paid", "bill_overdue", "settled", "awaiting_second_approval", "appealed"] as const) expect(COUNTED_STATUSES, s).toContain(s);
  });
});

describe("the period a claim counts in (India time)", () => {
  it("monthly: the calendar month, and the first instant of a month is already the new month", () => {
    expect(win("monthly", "2026-01-15T12:00")).toEqual({ from: ist("2026-01-01T00:00"), to: ist("2026-02-01T00:00") });
    expect(win("monthly", "2026-02-01T00:00")).toEqual({ from: ist("2026-02-01T00:00"), to: ist("2026-03-01T00:00") });
    expect(win("monthly", "2026-01-31T23:59")).toEqual({ from: ist("2026-01-01T00:00"), to: ist("2026-02-01T00:00") });
    expect(win("monthly", "2026-12-20T10:00")).toEqual({ from: ist("2026-12-01T00:00"), to: ist("2027-01-01T00:00") }); // across the year
  });
  it("a moment late in the evening in India is still that day in India although the clock abroad has moved on", () => {
    const at = new Date("2026-01-31T19:00:00Z"); // 00:30 on 1 February in India
    expect(periodWindow("monthly", at, 6)!.from).toEqual(ist("2026-02-01T00:00"));
  });
  it("per year: the academic year, which starts in the start month (June) and ends the day before", () => {
    expect(win("per_year", "2026-06-01T00:00")).toEqual({ from: ist("2026-06-01T00:00"), to: ist("2027-06-01T00:00") });
    expect(win("per_year", "2026-05-31T23:59")).toEqual({ from: ist("2025-06-01T00:00"), to: ist("2026-06-01T00:00") });
    expect(win("per_year", "2027-01-10T10:00")).toEqual({ from: ist("2026-06-01T00:00"), to: ist("2027-06-01T00:00") });
  });
  it("per year follows the start month setting", () => {
    expect(win("per_year", "2026-08-10T10:00", 1)).toEqual({ from: ist("2026-01-01T00:00"), to: ist("2027-01-01T00:00") });
    expect(win("per_year", "2026-03-10T10:00", 4)).toEqual({ from: ist("2025-04-01T00:00"), to: ist("2026-04-01T00:00") });
  });
  it("per semester: each half of the academic year", () => {
    expect(win("per_semester", "2026-06-01T00:00")).toEqual({ from: ist("2026-06-01T00:00"), to: ist("2026-12-01T00:00") });
    expect(win("per_semester", "2026-11-30T23:59")).toEqual({ from: ist("2026-06-01T00:00"), to: ist("2026-12-01T00:00") });
    expect(win("per_semester", "2026-12-01T00:00")).toEqual({ from: ist("2026-12-01T00:00"), to: ist("2027-06-01T00:00") });
    expect(win("per_semester", "2027-05-31T23:59")).toEqual({ from: ist("2026-12-01T00:00"), to: ist("2027-06-01T00:00") });
    expect(win("per_semester", "2026-08-10T10:00", 1)).toEqual({ from: ist("2026-07-01T00:00"), to: ist("2027-01-01T00:00") });
  });
  it("one time has no period at all; per incident has none to share: each claim stands alone", () => {
    expect(periodWindow("one_time", ist("2026-08-10T10:00"), 6)).toEqual({ from: null, to: null });
    expect(periodWindow("per_incident", ist("2026-08-10T10:00"), 6)).toBeNull();
  });
  it("the periods are contiguous and never overlap: the window ends exactly where the next begins", () => {
    for (const period of ["monthly", "per_semester", "per_year"] as const) {
      const first = periodWindow(period, ist("2026-09-15T10:00"), 6)!;
      const next = periodWindow(period, first.to!, 6)!;
      expect(next.from).toEqual(first.to);
      expect(periodWindow(period, new Date(first.to!.getTime() - 1), 6)).toEqual(first); // the last instant is still in this one
    }
  });
  it("every support period is handled", () => {
    for (const p of SUPPORT_PERIODS) expect(() => periodWindow(p, new Date(), 6), p).not.toThrow();
  });
});
