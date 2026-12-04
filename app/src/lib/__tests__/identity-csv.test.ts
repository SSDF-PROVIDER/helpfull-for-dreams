import { describe, expect, it } from "vitest";
import { maskId, nameKey, normalizeMobile, normalizeSecret } from "../identity";
import { RollListError, parseRollCsv } from "../roll-list";

describe("identity normalisers", () => {
  it("compares names without regard to case, punctuation or word order", () => {
    expect(nameKey("RAVI  Kumar. K")).toBe(nameKey("k ravi kumar"));
    expect(nameKey("Ravi Kumar")).not.toBe(nameKey("Ravi Kumari"));
  });
  it("normalises Indian mobile numbers", () => {
    for (const ok of ["9876543210", "+91 98765 43210", "919876543210", "09876543210", "98765-43210"]) expect(normalizeMobile(ok)).toBe("9876543210");
    for (const bad of ["12345", "5876543210", "98765432101", "abcdefghij", ""]) expect(normalizeMobile(bad)).toBeNull();
  });
  it("normalises dates of birth and admission numbers", () => {
    expect(normalizeSecret("5/3/2003")).toBe("2003-03-05");
    expect(normalizeSecret("05-03-2003")).toBe("2003-03-05");
    expect(normalizeSecret("2003-3-5")).toBe("2003-03-05");
    expect(normalizeSecret(" ADM 2021 045 ")).toBe("adm2021045");
  });
  it("masks ids in reports", () => {
    expect(maskId("21CS045")).toBe("21***45");
    expect(maskId("123")).toBe("***");
  });
});

describe("roll-list CSV", () => {
  const header = "student_id,name,passing_year,dob,mobile,email";
  it("reads rows, accepts column aliases and a BOM", () => {
    const r = parseRollCsv(`﻿Register No,Student Name,Passing Year,Date of Birth,Phone\n21CS045,Ravi Kumar,2026,05/03/2003,98765 43210`);
    expect(r.issues).toEqual([]);
    expect(r.rows[0]).toMatchObject({ studentId: "21CS045", name: "Ravi Kumar", passingYear: 2026, secondSecret: "2003-03-05", mobile: "9876543210", email: null });
  });
  it("lists every row it cannot use, with the reason and a masked id", () => {
    const r = parseRollCsv([header, "21CS001,A One,2026,2003-01-01,,", ",No Id,2026,,,", "21CS002,,2026,,,", "21CS003,C Three,abc,,,", "21CS001,A Dup,2026,,,", "21CS004,D Four,2026,,12345,", "21CS005,E Five,2026,,,not-an-email"].join("\n"));
    expect(r.rows.map((x) => x.studentId)).toEqual(["21CS001"]);
    expect(r.issues.map((i) => i.message)).toEqual([
      "missing student ID", "missing name", "passing year is not a valid year", "student ID appears more than once in the file",
      "mobile number is not a valid Indian mobile number", "email is not valid",
    ]);
    expect(r.issues.map((i) => i.line)).toEqual([3, 4, 5, 6, 7, 8]);
    expect(r.issues.some((i) => i.id.includes("21CS003"))).toBe(false); // masked
  });
  it("refuses a file with missing columns or no rows", () => {
    expect(() => parseRollCsv("student_id,name\n1,A")).toThrow(RollListError);
    expect(() => parseRollCsv("student_id,name,passing_year\n")).toThrow(/no rows/);
    expect(() => parseRollCsv('student_id,name,passing_year\n1,"unterminated,2026')).toThrow(RollListError);
  });
});
