import { degrees, PDFDocument, rgb, StandardFonts } from "pdf-lib";
import type { PDFFont, PDFPage } from "pdf-lib";
import type { UploadMime } from "./file-check";

/**
 * The watermark on every document a reviewer opens (issue #52, plan v0 section 11): who opened it and when, across
 * every page, so a saved copy or a screenshot still carries it. Every document becomes a PDF: an image is placed on a
 * page of its own; a PDF keeps its pages. The standard PDF fonts write Latin text only, so other characters become
 * "?" (the short id beside the name keeps the mark traceable to the person).
 */
export class WatermarkError extends Error {}

/** Characters the standard fonts can write (printable ASCII and Latin-1); anything else becomes "?". */
export const latinOnly = (s: string): string => s.replace(/[^\x20-\x7e\xa0-\xff]/g, "?");

/** The mark: "Seen by <name> (<id>) on 6 Dec 2026, 5:00 PM IST - confidential". */
export function watermarkText(name: string | null, personId: string, at: Date): string {
  const when = at.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true });
  return latinOnly(`Seen by ${name?.trim() || "staff"} (${personId.slice(0, 8)}) on ${when} IST - confidential`);
}

const MAX_IMAGE_PAGE = 842; // an image page is at most A4's long side, in points

function stamp(page: PDFPage, font: PDFFont, text: string): void {
  const { width, height } = page.getSize();
  const size = Math.max(10, Math.min(width, height) / 32);
  const step = size * 9;
  // Repeated diagonally over the whole page, light enough to read the document through it.
  for (let y = -height; y < height * 2; y += step) {
    for (let x = -width; x < width * 2; x += font.widthOfTextAtSize(text, size) + step) {
      page.drawText(text, { x, y, size, font, color: rgb(0.75, 0.1, 0.1), opacity: 0.18, rotate: degrees(30) });
    }
  }
  // And plainly along the bottom edge.
  const foot = Math.max(7, size * 0.7);
  page.drawRectangle({ x: 0, y: 0, width, height: foot * 2, color: rgb(1, 1, 1), opacity: 0.85 });
  page.drawText(text, { x: foot, y: foot * 0.6, size: foot, font, color: rgb(0.6, 0, 0) });
}

/** The document as a PDF with the mark on every page. A file that cannot be read this way is refused (WatermarkError), never sent as it is. */
export async function watermarked(bytes: Buffer, contentType: UploadMime, text: string): Promise<Uint8Array> {
  try {
    let doc: PDFDocument;
    if (contentType === "application/pdf") doc = await PDFDocument.load(bytes, { updateMetadata: false });
    else {
      doc = await PDFDocument.create();
      const img = contentType === "image/png" ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
      const scale = Math.min(1, MAX_IMAGE_PAGE / Math.max(img.width, img.height));
      const w = img.width * scale, h = img.height * scale;
      doc.addPage([w, h]).drawImage(img, { x: 0, y: 0, width: w, height: h });
    }
    const font = await doc.embedFont(StandardFonts.Helvetica);
    const pages = doc.getPages();
    if (pages.length === 0) throw new Error("no pages");
    for (const page of pages) stamp(page, font, text);
    doc.setTitle(text);
    return await doc.save();
  } catch {
    throw new WatermarkError(contentType === "application/pdf"
      ? "This PDF cannot be opened in the viewer (it may be damaged or protected). Ask the student for another copy."
      : "This picture cannot be opened in the viewer (it may be damaged). Ask the student for another copy.");
  }
}
