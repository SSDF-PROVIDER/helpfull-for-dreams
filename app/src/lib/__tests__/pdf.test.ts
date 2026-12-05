import { describe, expect, it } from "vitest";
import { amountInWords, pdfText, renderPdf, rupeesInWords, wrap } from "../pdf";

describe("receipt PDF helpers", () => {
  it("writes amounts in words the Indian way", () => {
    expect(rupeesInWords(0)).toBe("Zero");
    expect(rupeesInWords(15)).toBe("Fifteen");
    expect(rupeesInWords(1_25_000)).toBe("One Lakh Twenty Five Thousand");
    expect(rupeesInWords(12_34_56_789)).toBe("Twelve Crore Thirty Four Lakh Fifty Six Thousand Seven Hundred Eighty Nine");
    expect(rupeesInWords(100)).toBe("One Hundred");
    expect(amountInWords(12_500_50)).toBe("Rupees Twelve Thousand Five Hundred and Fifty Paise only");
    expect(amountInWords(500_00)).toBe("Rupees Five Hundred only");
  });
  it("escapes PDF string characters and replaces what Helvetica cannot show", () => {
    expect(pdfText("a (b) \\ c")).toBe("a \\(b\\) \\\\ c");
    expect(pdfText("₹5")).toBe("Rs 5");
    expect(pdfText("பிரியா")).toMatch(/^\?+$/);
  });
  it("wraps long lines", () => {
    const lines = wrap("word ".repeat(100), 11);
    expect(lines.length).toBeGreaterThan(1);
    for (const l of lines) expect(l.length).toBeLessThanOrEqual(87);
  });
  it("produces a well-formed PDF whose cross-reference offsets point at each object", () => {
    const pdf = renderPdf([{ text: "Hello", bold: true }, { text: "World (test)" }], "T");
    const s = pdf.toString("latin1");
    expect(s.startsWith("%PDF-1.4")).toBe(true);
    expect(s.trimEnd().endsWith("%%EOF")).toBe(true);
    const xrefAt = Number(/startxref\n(\d+)/.exec(s)![1]);
    expect(s.slice(xrefAt, xrefAt + 4)).toBe("xref");
    const offsets = [...s.slice(xrefAt).matchAll(/^(\d{10}) 00000 n $/gm)].map((m) => Number(m[1]));
    offsets.forEach((off, i) => expect(s.slice(off)).toMatch(new RegExp(`^${i + 1} 0 obj\\n`)));
    expect(s).toContain("(World \\(test\\)) Tj");
  });
});
