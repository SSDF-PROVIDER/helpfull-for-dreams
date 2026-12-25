import { describe, expect, it } from "vitest";
import { detailToFix } from "@/components/client/messages";
import { StudentAuthError } from "../otp";
import { validateSignup, yearProblem } from "../fallback";

describe("a refused sign-up names the box to change", () => {
  const YEARS = { min: 2023, max: 2034 };
  const refusal = (over: object): string[] => {
    const ok = { studentId: "23TST01", name: "A Student", passingYear: 2027, mobile: "9876543210", email: "a@example.org", password: "correct horse battery staple", proofType: "id_card", file: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0]) };
    try { validateSignup({ ...ok, ...over }, YEARS); return []; } catch (e) { return (e as StudentAuthError).details ?? []; }
  };
  it.each([
    [{ password: "short" }, "Password:"], [{ password: "111111111111" }, "Password:"], [{ password: "password1234" }, "Password:"], [{ passingYear: 27 }, "Passing year:"], [{ passingYear: 2022 }, "Passing year:"], [{ passingYear: 2035 }, "Passing year:"],
    [{ mobile: "12335" }, "Mobile number:"], [{ email: "" }, "Email:"], [{ email: "nope" }, "Email:"], [{ name: " " }, "Full name:"], [{ file: Buffer.from("not a photo at all") }, "ID card front:"],
  ])("%j", (over, box) => {
    const said = refusal(over).map(detailToFix);
    expect(said.length).toBeGreaterThan(0);
    for (const s of said) expect(s.startsWith(box), s).toBe(true);
  });
  it("good details are not refused", () => expect(refusal({})).toEqual([]));
  it("the oldest and newest accepted years are accepted", () => { expect(refusal({ passingYear: 2023 })).toEqual([]); expect(refusal({ passingYear: 2034 })).toEqual([]); });
  it("an out-of-range year names the years allowed", () => expect(detailToFix(yearProblem(YEARS))).toBe("Passing year: the full year you finish, from 2023 to 2034."));
});
