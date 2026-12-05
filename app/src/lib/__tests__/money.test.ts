import { describe, expect, it } from "vitest";
import { formatRupees, parseRupees, rupees, rupeesText } from "../money";

describe("money", () => {
  it("rupees to paise", () => {
    expect(rupees(1)).toBe(100);
    expect(rupees(1500.5)).toBe(150050);
  });
  it("shows rupees the Indian way", () => {
    expect(formatRupees(150_000_00)).toBe("₹1,50,000");
    expect(formatRupees(124_000_00)).toBe("₹1,24,000");
    expect(formatRupees(150050)).toBe("₹1,500.50");
    expect(formatRupees(100)).toBe("₹1");
    expect(rupeesText(1_234_50)).toBe("1,234.50"); // the same digits without the symbol, for SMS and receipts
  });
  it("reads an amount typed in a form: whole rupees or up to two decimals, nothing else", () => {
    expect(parseRupees(500)).toBe(50000);
    expect(parseRupees(0.1 + 0.2)).toBe(30); // floating point noise is not a third decimal
    expect(parseRupees(12.34)).toBe(1234);
    for (const bad of [12.345, -1, NaN, Infinity, "12", null, undefined]) expect(parseRupees(bad), String(bad)).toBeNull();
  });
});
