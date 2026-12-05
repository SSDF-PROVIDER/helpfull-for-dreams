import { describe, expect, it } from "vitest";
import { billKey, normalizeBillText } from "../fraud";

describe("bill text for comparing", () => {
  it("capitals, spaces and punctuation do not matter", () => {
    for (const same of ["INV-001", "inv 001", "Inv/001", "  INV . 001  ", "inv_001", "(INV)001", "INV\t001"]) expect(normalizeBillText(same), same).toBe("inv001");
  });
  it("letters and digits do, so different numbers stay different", () => {
    expect(normalizeBillText("INV-001")).not.toBe(normalizeBillText("INV-0001"));
    expect(normalizeBillText("A1")).not.toBe(normalizeBillText("A7"));
    expect(normalizeBillText("123")).not.toBe(normalizeBillText("321"));
  });
  it("works for any script, including Tamil, with its vowel signs (not stripped as punctuation)", () => {
    expect(normalizeBillText("கல்லூரி கடை")).toBe("கல்லூரிகடை");
    expect(normalizeBillText("கல்லூரி-கடை.")).toBe(normalizeBillText("கல்லூரி கடை"));
    expect(normalizeBillText("கடை")).not.toBe(normalizeBillText("கட"));
  });
  it("look-alike forms of the same character are the same (full-width digits, fancy letters)", () => {
    expect(normalizeBillText("ＩＮＶ－００１")).toBe("inv001");
    expect(normalizeBillText("ﬁle 1")).toBe("file1");
  });
  it("a digit is the same digit in any script: Devanagari, Tamil, Arabic-Indic and Bengali digits equal ASCII ones", () => {
    const digits = (zero: number) => Array.from({ length: 10 }, (_, i) => String.fromCodePoint(zero + i)).join("");
    for (const [script, zero] of [["Devanagari", 0x966], ["Tamil", 0xbe6], ["Arabic-Indic", 0x660], ["Bengali", 0x9e6], ["Gujarati", 0xae6], ["Telugu", 0xc66], ["Kannada", 0xce6], ["Malayalam", 0xd66]] as const) {
      expect(normalizeBillText(digits(zero)), script).toBe("0123456789");
    }
    expect(normalizeBillText("INV-123")).toBe(normalizeBillText("INV-१२३"));
    expect(normalizeBillText("INV-123")).toBe(normalizeBillText("INV-௧௨௩"));
    expect(normalizeBillText("INV-123")).not.toBe(normalizeBillText("INV-१२४")); // a different number stays different
  });
  it("a capital dotted I does not leave a stray dot, so it matches the plain letter", () => {
    expect(normalizeBillText("İNV1")).toBe("inv1");
    expect(normalizeBillText("İSTANBUL")).toBe(normalizeBillText("istanbul"));
  });
  it("the key of the same bill written with another script's digits is the same", () => {
    expect(billKey({ billNumber: "BILL ४५६", vendor: "Store", amountPaise: 100 })).toBe(billKey({ billNumber: "bill 456", vendor: "store", amountPaise: 100 }));
  });
  it("nothing but punctuation is nothing", () => expect(normalizeBillText("--- . ,")).toBe(""));
});

describe("the key of a bill: number + seller + amount", () => {
  const bill = { billNumber: "INV-001", vendor: "College Store", amountPaise: 150000 };
  it("is the same for the same bill written differently", () => {
    expect(billKey(bill)).toBe("inv001|collegestore|150000");
    expect(billKey({ ...bill, billNumber: "inv 001", vendor: "college-store." })).toBe(billKey(bill));
  });
  it("differs when any of the three differs, even by one paise", () => {
    for (const other of [{ billNumber: "INV-002" }, { vendor: "Campus Store" }, { amountPaise: 150001 }]) expect(billKey({ ...bill, ...other })).not.toBe(billKey(bill));
  });
  it("two different bills cannot make the same key by running the parts together (the parts are kept apart)", () => {
    expect(billKey({ billNumber: "AB", vendor: "C", amountPaise: 100 })).not.toBe(billKey({ billNumber: "A", vendor: "BC", amountPaise: 100 }));
    expect(billKey({ billNumber: "1", vendor: "23", amountPaise: 100 })).not.toBe(billKey({ billNumber: "12", vendor: "3", amountPaise: 100 }));
  });
  it("is nothing when the number, the seller or the amount is missing: then there is nothing to match", () => {
    expect(billKey({ ...bill, billNumber: "" })).toBeNull();
    expect(billKey({ ...bill, vendor: "  " })).toBeNull();
    expect(billKey({ ...bill, billNumber: "---" })).toBeNull();
    expect(billKey({ ...bill, amountPaise: null })).toBeNull();
    expect(billKey({ ...bill, amountPaise: 0 })).toBeNull();
  });
});
