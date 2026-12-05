import { describe, expect, it } from "vitest";
import { academicYearEnd, academicYearLabel, academicYearStart, desiredStatus } from "../lifecycle";

const z = (s: string) => new Date(s);

describe("academic year (named by the year it ends)", () => {
  it("year correct across the June boundary, on the Indian calendar", () => {
    expect(academicYearEnd(z("2026-11-15T10:00:00Z"))).toBe(2027); // November 2026 is 2026-27
    expect(academicYearEnd(z("2027-05-31T18:29:59Z"))).toBe(2027); // 31 May 23:59 India
    expect(academicYearEnd(z("2027-05-31T18:30:00Z"))).toBe(2028); // 1 June 00:00 India
    expect(academicYearEnd(z("2027-06-01T00:00:00Z"))).toBe(2028);
    expect(academicYearEnd(z("2027-01-01T00:00:00Z"))).toBe(2027);
  });
  it("labels and start instants", () => {
    expect(academicYearLabel(2027)).toBe("2026-27");
    expect(academicYearLabel(2100)).toBe("2099-00");
    expect(academicYearStart(2028).toISOString()).toBe("2027-05-31T18:30:00.000Z");
  });
  it("the start month is a setting", () => {
    expect(academicYearEnd(z("2026-07-15T10:00:00Z"), 7)).toBe(2027);
    expect(academicYearEnd(z("2026-06-15T10:00:00Z"), 7)).toBe(2026);
    expect(academicYearEnd(z("2026-12-15T10:00:00Z"), 1)).toBe(2027);
  });
});

describe("status follows the dates (passing year Y, window 3)", () => {
  const Y = 2027;
  it("active through the final year, graduated for three more academic years, then expired", () => {
    expect(desiredStatus(Y, 2026, 3)).toBe("active"); // before the final year
    expect(desiredStatus(Y, Y, 3)).toBe("active"); // the final year (ends 31 May Y)
    expect(desiredStatus(Y, Y + 1, 3)).toBe("graduated"); // from 1 June Y
    expect(desiredStatus(Y, Y + 3, 3)).toBe("graduated"); // through 31 May Y+3
    expect(desiredStatus(Y, Y + 4, 3)).toBe("expired"); // from 1 June Y+3
  });
  it("the window length is a setting", () => {
    expect(desiredStatus(Y, Y + 2, 1)).toBe("expired");
    expect(desiredStatus(Y, Y + 1, 0)).toBe("expired");
    expect(desiredStatus(Y, Y + 10, 10)).toBe("graduated");
  });
});
