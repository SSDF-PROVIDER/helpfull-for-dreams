/**
 * Writing CSV files people open in a spreadsheet (the bank batch file, report exports). A value a spreadsheet would run as a
 * formula (starting with = + - @) is written as text, line breaks become spaces, and commas or quotes are quoted.
 */
export function csvCell(v: string | number | null | undefined): string {
  if (typeof v === "number") return String(v);
  const s = (v ?? "").replace(/[\r\n]+/g, " ").trim();
  const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
  return /[",]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** One CSV document: a header row and the rows, with Windows line endings (what spreadsheets and bank portals expect). */
export const toCsv = (header: readonly string[], rows: readonly (readonly (string | number | null | undefined)[])[]): string =>
  [header, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";

export const CSV_TYPE = "text/csv; charset=utf-8";
