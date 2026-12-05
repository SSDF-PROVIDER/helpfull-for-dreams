import { describe, expect, it } from "vitest";
import { StatementFormatError, amountPaise, candidateReferences, csvRows, parseStatement, statementDate } from "../statement-csv";

const hdfcLike = [
  "Trust account statement,,,,,,",
  "Account No: XXXX4321,,,,,,",
  "",
  "Date,Narration,Chq./Ref.No.,Value Dt,Withdrawal Amt.,Deposit Amt.,Closing Balance",
  '01/12/26,"NEFT CR-SBIN0001234-DONOR, ONE",N335261234567,01/12/26,,"25,000.00","1,25,000.00"',
  "02/12/26,IMPS-412345678901-PRIYA SHARMA,412345678901,02/12/26,4000.00,,\"1,21,000.00\"",
  "03/12/26,CHARGES,,03/12/26,17.70,,120982.30",
  ",,,,,,",
  "Total,,,,4017.70,25000.00,",
].join("\r\n");

describe("bank statement CSV", () => {
  it("reads quoted fields, commas and line breaks inside quotes", () => {
    expect(csvRows('a,"b, c","d ""e"""\n"f\ng",h')).toEqual([["a", "b, c", 'd "e"'], ["f\ng", "h"]]);
  });

  it("reads amounts the way banks write them, in whole paise", () => {
    expect(amountPaise("1,23,456.7")).toBe(12_345_670);
    expect(amountPaise("₹ 1,000.00 Cr")).toBe(100_000);
    expect(amountPaise("Rs. 17.7")).toBe(1770);
    expect(amountPaise("")).toBe(0);
    expect(amountPaise("-")).toBe(0);
    expect(amountPaise("12.345")).toBeNull();
    expect(amountPaise("abc")).toBeNull();
  });

  it("reads dates day first, in the usual forms", () => {
    for (const s of ["05/12/2026", "05-12-26", "2026-12-05", "05-Dec-2026", "5 Dec 2026", "05/12/2026 10:42:00"]) expect(statementDate(s), s).toBe("2026-12-05");
    expect(statementDate("31/02/2026")).toBeNull();
    expect(statementDate("Total")).toBeNull();
  });

  it("finds the header below the account details, skips totals, and checks the running balance", () => {
    const s = parseStatement(hdfcLike);
    expect(s).toMatchObject({ periodFrom: "2026-12-01", periodTo: "2026-12-03", openingBalancePaise: 10_000_000, closingBalancePaise: 12_098_230 });
    expect(s.lines.map((l) => [l.direction, l.amountPaise, l.reference])).toEqual([["credit", 2_500_000, "N335261234567"], ["debit", 400_000, "412345678901"], ["debit", 1770, ""]]);
  });

  it("puts a newest-first file in date order", () => {
    const rows = hdfcLike.split("\r\n");
    const flipped = [...rows.slice(0, 4), rows[6], rows[5], rows[4]].join("\n");
    expect(parseStatement(flipped).lines.map((l) => l.date)).toEqual(["2026-12-01", "2026-12-02", "2026-12-03"]);
  });

  it("refuses a file it cannot read, naming each problem and its line", () => {
    const bad = hdfcLike.replace("4000.00,,\"1,21,000.00\"", "4000.00,,\"1,20,000.00\"").replace("03/12/26,CHARGES", "33/12/26,CHARGES");
    try {
      parseStatement(bad);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(StatementFormatError);
      expect((e as StatementFormatError).problems).toEqual(['line 7: "33/12/26" is not a date']);
    }
    expect(() => parseStatement(hdfcLike.replace("4000.00,,\"1,21,000.00\"", "4000.00,,\"1,20,000.00\""))).toThrow(/line 6: the balance does not add up/);
    expect(() => parseStatement("Date,Amount\n01/12/26,5")).toThrow(/no header row/);
    expect(() => parseStatement("Date,Debit,Credit\n01/12/26,5,")).toThrow(/no balance column/);
  });

  it("offers every part of a line that could be the recorded reference", () => {
    expect(candidateReferences({ reference: "", narration: "IMPS/P2A/412345678901/PRIYA" })).toEqual(["412345678901"]);
    expect(candidateReferences({ reference: "n3352 6", narration: "NEFT CR" })).toEqual(["N3352 6"]);
  });
});
