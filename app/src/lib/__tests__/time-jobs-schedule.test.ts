import { describe, expect, it } from "vitest";
import { dailyAt, every, latestSlot, slotsAfter, weeklyOn } from "../jobs";
import { addIstDays, deadlineAfterDays, isQuietHours, istDate, nextQuietEnd, pastDateProblem, startOfIstDay } from "../time";
import { z } from "./helpers";


describe("Indian time", () => {
  it("the Indian day starts at 18:30 UTC the evening before", () => {
    expect(istDate(z("2026-12-31T18:29:59Z"))).toBe("2026-12-31");
    expect(istDate(z("2026-12-31T18:30:00Z"))).toBe("2027-01-01");
    expect(startOfIstDay(z("2026-12-31T20:00:00Z")).toISOString()).toBe("2026-12-31T18:30:00.000Z");
    expect(startOfIstDay(z("2026-12-31T18:30:00Z")).toISOString()).toBe("2026-12-31T18:30:00.000Z");
    expect(addIstDays(z("2026-12-01T10:00:00Z"), 3).toISOString()).toBe("2026-12-03T18:30:00.000Z");
  });
  it("day 14 ends at midnight India time, not at 5:30 AM", () => {
    // paid at 01:30 India time on 2 Dec (= 20:00 UTC on 1 Dec): day 14 is 16 Dec and ends at the start of 17 Dec in India
    expect(deadlineAfterDays(z("2026-12-01T20:00:00Z"), 14).toISOString()).toBe("2026-12-16T18:30:00.000Z");
    // paid late the same Indian evening: same deadline
    expect(deadlineAfterDays(z("2026-12-02T17:00:00Z"), 14).toISOString()).toBe("2026-12-16T18:30:00.000Z");
    // paid just after Indian midnight: a day later
    expect(deadlineAfterDays(z("2026-12-02T18:31:00Z"), 14).toISOString()).toBe("2026-12-17T18:30:00.000Z");
  });
  it("quiet hours are 9 PM to 8 AM India time", () => {
    expect(isQuietHours(z("2026-12-01T15:29:00Z"))).toBe(false); // 20:59
    expect(isQuietHours(z("2026-12-01T15:30:00Z"))).toBe(true); // 21:00
    expect(isQuietHours(z("2026-12-02T02:29:00Z"))).toBe(true); // 07:59
    expect(isQuietHours(z("2026-12-02T02:30:00Z"))).toBe(false); // 08:00
    expect(isQuietHours(z("2026-12-01T19:30:00Z"))).toBe(true); // 01:00
  });
  it("a held message goes out at the next 8 AM India time", () => {
    expect(nextQuietEnd(z("2026-12-01T16:30:00Z")).toISOString()).toBe("2026-12-02T02:30:00.000Z"); // 22:00 -> 08:00 next day
    expect(nextQuietEnd(z("2026-12-01T19:30:00Z")).toISOString()).toBe("2026-12-02T02:30:00.000Z"); // 01:00 -> 08:00 same day
    expect(nextQuietEnd(z("2026-12-02T04:30:00Z")).toISOString()).toBe("2026-12-02T04:30:00.000Z"); // 10:00, not quiet
  });
});

describe("schedules", () => {
  it("every N minutes lands on clean boundaries", () => {
    expect(latestSlot(every(10), z("2040-01-01T10:07:30Z")).toISOString()).toBe("2040-01-01T10:00:00.000Z");
    expect(latestSlot(every(1), z("2040-01-01T10:07:30Z")).toISOString()).toBe("2040-01-01T10:07:00.000Z");
    expect(slotsAfter(every(10), z("2040-01-01T10:00:00Z"), z("2040-01-01T10:35:00Z")).map((d) => d.toISOString().slice(11, 16))).toEqual(["10:10", "10:20", "10:30"]);
  });
  it("daily jobs run at a time in India", () => {
    // 03:00 India = 21:30 UTC the evening before
    expect(latestSlot(dailyAt("03:00"), z("2040-01-01T22:00:00Z")).toISOString()).toBe("2040-01-01T21:30:00.000Z");
    expect(latestSlot(dailyAt("03:00"), z("2040-01-01T21:00:00Z")).toISOString()).toBe("2039-12-31T21:30:00.000Z");
    expect(slotsAfter(dailyAt("03:00"), z("2040-01-01T21:30:00Z"), z("2040-01-04T12:00:00Z")).map((d) => d.toISOString())).toEqual([
      "2040-01-02T21:30:00.000Z", "2040-01-03T21:30:00.000Z", "2040-01-04T21:30:00.000Z",
    ].slice(0, 2));
  });
  it("weekly jobs run on a weekday in India", () => {
    // Monday 09:00 India = Monday 03:30 UTC; 9 Dec 2026 is a Wednesday
    expect(latestSlot(weeklyOn(1, "09:00"), z("2026-12-09T10:00:00Z")).toISOString()).toBe("2026-12-07T03:30:00.000Z");
    expect(latestSlot(weeklyOn(1, "09:00"), z("2026-12-07T03:00:00Z")).toISOString()).toBe("2026-11-30T03:30:00.000Z"); // before Monday's slot
  });
  it("limits how many missed slots it returns", () => {
    expect(slotsAfter(every(1), z("2040-01-01T00:00:00Z"), z("2040-01-01T10:00:00Z"), 3)).toHaveLength(3);
  });
  it("refuses a badly written time", () => {
    expect(() => latestSlot(dailyAt("3am"), new Date())).toThrow(/HH:MM/);
    expect(() => latestSlot(dailyAt("24:00"), new Date())).toThrow(/HH:MM/);
  });
});

describe("dates people type", () => {
  const now = new Date("2026-12-05T20:00:00Z"); // already 6 December in India
  it("accepts today and earlier (India time), and names the problem otherwise", () => {
    expect(pastDateProblem("date paid", "2026-12-06", now)).toBeNull();
    expect(pastDateProblem("date paid", "2026-12-07", now)).toBe("date paid: cannot be in the future");
    for (const bad of ["2026-02-30", "2026-13-01", "5/12/2026", ""]) expect(pastDateProblem("date paid", bad, now)).toBe("date paid: YYYY-MM-DD");
  });
});
