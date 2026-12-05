/**
 * A very small PDF writer for one-page text documents (donation receipts). No dependency: the page is a list of
 * lines in the built-in Helvetica fonts, which every PDF reader has. Text is Latin-1; anything else (₹, Tamil)
 * is replaced, so callers write "Rs" and names in English letters.
 */
export interface PdfLine {
  text: string;
  size?: number;
  bold?: boolean;
  /** Extra space above the line, in points. */
  gapBefore?: number;
}

const PAGE_W = 595; // A4 in points
const PAGE_H = 842;
const MARGIN = 56;

/** Keeps Latin-1 printable characters and escapes the three that PDF strings treat specially. */
export function pdfText(s: string): string {
  return s
    .normalize("NFC")
    .replace(/₹/g, "Rs ")
    .replace(/[^\x20-\x7E\xA0-\xFF]/g, "?")
    .replace(/[\\()]/g, (c) => `\\${c}`);
}

/** Splits a long line so it fits the page width (an estimate: Helvetica is about half its size wide on average). */
export function wrap(text: string, size: number, width = PAGE_W - 2 * MARGIN): string[] {
  const max = Math.max(10, Math.floor(width / (size * 0.5)));
  const out: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (line && (line + " " + word).length > max) {
      out.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  out.push(line);
  return out;
}

export function renderPdf(lines: readonly PdfLine[], title = "Document"): Buffer {
  let y = PAGE_H - MARGIN;
  const ops: string[] = ["BT"];
  for (const l of lines) {
    const size = l.size ?? 11;
    y -= l.gapBefore ?? 0;
    for (const part of wrap(l.text, size)) {
      y -= size * 1.4;
      ops.push(`/${l.bold ? "F2" : "F1"} ${size} Tf 1 0 0 1 ${MARGIN} ${y.toFixed(1)} Tm (${pdfText(part)}) Tj`);
    }
  }
  ops.push("ET");
  const stream = ops.join("\n");

  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>",
    `<< /Length ${Buffer.byteLength(stream, "latin1")} >>\nstream\n${stream}\nendstream`,
    `<< /Title (${pdfText(title)}) /Producer (SSDF) >>`,
  ];
  let body = "%PDF-1.4\n%\xE2\xE3\xCF\xD3\n";
  const offsets: number[] = [];
  objects.forEach((o, i) => {
    offsets.push(Buffer.byteLength(body, "latin1"));
    body += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = Buffer.byteLength(body, "latin1");
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) body += `${String(off).padStart(10, "0")} 00000 n \n`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R /Info ${objects.length} 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(body, "latin1");
}

const ONES = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve",
  "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

function below1000(n: number): string {
  const h = Math.floor(n / 100);
  const r = n % 100;
  const rest = r < 20 ? ONES[r]! : `${TENS[Math.floor(r / 10)]}${r % 10 ? ` ${ONES[r % 10]}` : ""}`;
  return [h ? `${ONES[h]} Hundred` : "", rest].filter(Boolean).join(" ");
}

/** Whole rupees in words, the Indian way: 1,25,000 → "One Lakh Twenty Five Thousand". */
export function rupeesInWords(rupees: number): string {
  if (!Number.isSafeInteger(rupees) || rupees < 0) throw new Error("rupees must be a whole, non-negative number");
  if (rupees === 0) return "Zero";
  const crore = Math.floor(rupees / 1_00_00_000);
  const lakh = Math.floor((rupees % 1_00_00_000) / 1_00_000);
  const thousand = Math.floor((rupees % 1_00_000) / 1000);
  const rest = rupees % 1000;
  return [
    crore ? `${crore >= 1000 ? rupeesInWords(crore) : below1000(crore)} Crore` : "",
    lakh ? `${below1000(lakh)} Lakh` : "",
    thousand ? `${below1000(thousand)} Thousand` : "",
    rest ? below1000(rest) : "",
  ].filter(Boolean).join(" ");
}

/** "Rupees Twelve Thousand Five Hundred and Fifty Paise only" from paise. */
export function amountInWords(paise: number): string {
  const r = Math.floor(paise / 100);
  const p = paise % 100;
  return `Rupees ${rupeesInWords(r)}${p ? ` and ${rupeesInWords(p)} Paise` : ""} only`;
}
