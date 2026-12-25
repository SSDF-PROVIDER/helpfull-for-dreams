import { describe, expect, it } from "vitest";
import { CLAIM_FORM, draftProblems } from "../claim-form";
import { CATEGORY_LIMITS } from "../categories";
import { rupees } from "../money";
import { addIstDays, istDate } from "../time";

const now = new Date("2026-08-15T10:00:00Z");
const today = istDate(now);
const F = CLAIM_FORM;
const item = (description = "Book", price = 500) => ({ description, amountPaise: rupees(price) });

describe("what the claim form accepts", () => {
  it("an empty draft is fine: a student can save before filling anything in", () => expect(draftProblems({}, now)).toEqual([]));
  it("a complete form is fine", () => {
    expect(draftProblems({ amountPaise: rupees(1500), purpose: "Textbooks", billNumber: "INV-12", vendor: "College Store", billDate: today, items: [item("A", 500), item("B", 1000)] }, now)).toEqual([]);
  });
  it("the amount must be a whole number of paise, above zero and not above the largest the fund pays", () => {
    for (const bad of [0, -100, 150.5, Number.NaN, CATEGORY_LIMITS.maxPaiseCeiling + 1]) expect(draftProblems({ amountPaise: bad }, now), String(bad)).toHaveLength(1);
    for (const good of [1, rupees(1500), CATEGORY_LIMITS.maxPaiseCeiling]) expect(draftProblems({ amountPaise: good }, now), String(good)).toEqual([]);
    expect(draftProblems({ amountPaise: null }, now)).toEqual([]); // cleared
    expect(draftProblems({ amountPaise: -100 }, now)).toEqual(["amount: must be more than ₹0"]); // not "two decimals" (#152)
    expect(draftProblems({ amountPaise: 150.5 }, now)).toEqual(["amount: enter an amount in rupees, at most two decimals"]);
  });
  it("text has a length limit counted without spaces at the ends", () => {
    expect(draftProblems({ purpose: "p".repeat(F.purpose + 1) }, now)).toHaveLength(1);
    expect(draftProblems({ purpose: ` ${"p".repeat(F.purpose)} ` }, now)).toEqual([]);
    expect(draftProblems({ billNumber: "n".repeat(F.billNumber + 1) }, now)).toHaveLength(1);
    expect(draftProblems({ vendor: "v".repeat(F.vendor + 1) }, now)).toHaveLength(1);
  });
  it("the bill date must be a real date, today or earlier (India time), or empty", () => {
    expect(draftProblems({ billDate: today }, now)).toEqual([]);
    expect(draftProblems({ billDate: istDate(addIstDays(now, -400)) }, now)).toEqual([]);
    expect(draftProblems({ billDate: "" }, now)).toEqual([]);
    expect(draftProblems({ billDate: istDate(addIstDays(now, 1)) }, now)).toEqual(["bill date: cannot be in the future"]);
    for (const bad of ["2026-02-30", "2026-13-01", "15/08/2026", "yesterday", "2026-8-5"]) expect(draftProblems({ billDate: bad }, now), bad).toEqual(["bill date: use the date on the bill"]);
  });
  it("India's date decides 'today', not the server's: just after midnight in India is already the next day", () => {
    const justAfterIstMidnight = new Date("2026-08-15T18:35:00Z"); // 00:05 on the 16th in India
    expect(draftProblems({ billDate: "2026-08-16" }, justAfterIstMidnight)).toEqual([]);
    expect(draftProblems({ billDate: "2026-08-16" }, new Date("2026-08-15T18:00:00Z"))).toHaveLength(1); // 23:30 on the 15th in India
  });
  it("a course end date must be a real date from today to five years ahead: the proof is due AFTER the course ends", () => {
    expect(draftProblems({ courseEndDate: today }, now)).toEqual([]);
    expect(draftProblems({ courseEndDate: istDate(addIstDays(now, 400)) }, now)).toEqual([]);
    expect(draftProblems({ courseEndDate: "" }, now)).toEqual([]);
    expect(draftProblems({ courseEndDate: istDate(addIstDays(now, -1)) }, now)).toEqual(["course end date: it cannot be in the past (the proof is due after the course ends)"]);
    expect(draftProblems({ courseEndDate: istDate(addIstDays(now, 6 * 366)) }, now)).toEqual(["course end date: not more than 5 years ahead"]);
    expect(draftProblems({ courseEndDate: "2026-02-30" }, now)).toEqual(["course end date: use the date the course ends"]);
  });
  it("each item needs a description and a price above zero, and there is a limit on how many", () => {
    expect(draftProblems({ items: [item("", 100)] }, now)).toEqual(["item 1: describe it in 1 to 100 characters"]);
    expect(draftProblems({ items: [item("x".repeat(F.itemDescription + 1), 100)] }, now)).toHaveLength(1);
    expect(draftProblems({ items: [item("ok", 100), { description: "free", amountPaise: 0 }] }, now)).toEqual(["item 2 price: must be more than ₹0"]);
    expect(draftProblems({ items: Array.from({ length: F.maxItems + 1 }, () => item()) }, now)).toContain(`items: at most ${F.maxItems}`);
    expect(draftProblems({ items: Array.from({ length: F.maxItems }, () => item()) }, now)).toEqual([]);
  });
  it("with items, the amount must equal their total (and may be left out: the total is used)", () => {
    expect(draftProblems({ items: [item("A", 500), item("B", 250)], amountPaise: rupees(750) }, now)).toEqual([]);
    expect(draftProblems({ items: [item("A", 500), item("B", 250)] }, now)).toEqual([]);
    expect(draftProblems({ items: [item("A", 500), item("B", 250)], amountPaise: rupees(700) }, now)).toEqual(["amount: it must equal the total of the items (₹750)"]);
  });
  it("every problem is reported at once, so a student fixes the form in one go", () => {
    expect(draftProblems({ amountPaise: -1, billDate: "nope", purpose: "p".repeat(F.purpose + 1) }, now)).toHaveLength(3);
  });
});
