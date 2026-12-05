/**
 * Reads a bank statement CSV as downloaded from net banking (issue #64). Banks differ, so columns are found by their
 * header names (the usual Indian net-banking names are listed below; add a bank's names here when it is chosen).
 * Lines above the header (account details) and below the last transaction (totals) are skipped. Amounts become whole
 * paise; the running balance must add up line by line, which catches a file read the wrong way.
 */
export interface StatementLine {
  lineNo: number; date: string; direction: "debit" | "credit"; amountPaise: number; reference: string; narration: string; balancePaise: number | null;
}
export interface ParsedStatement {
  lines: StatementLine[]; periodFrom: string; periodTo: string; openingBalancePaise: number; closingBalancePaise: number;
}
export class StatementFormatError extends Error {
  constructor(public problems: string[]) {
    super(problems.join("; "));
    this.name = "StatementFormatError";
  }
}

/** Header names, compared without case, spaces or punctuation. The first column found for each wins. */
const COLUMNS = {
  date: ["txndate", "transactiondate", "trandate", "date", "postdate", "postingdate", "valuedate"],
  narration: ["narration", "description", "particulars", "transactiondetails", "remarks", "details", "transactionremarks"],
  reference: ["chqrefno", "refchqno", "chequerefno", "refno", "referenceno", "utr", "utrno", "chequeno", "chqno", "reference", "transactionid"],
  debit: ["withdrawalamt", "withdrawalamount", "withdrawalamountinr", "withdrawal", "withdrawals", "debit", "debitamount", "debitamt", "dr"],
  credit: ["depositamt", "depositamount", "depositamountinr", "deposit", "deposits", "credit", "creditamount", "creditamt", "cr"],
  balance: ["closingbalance", "balance", "balanceinr", "runningbalance", "availablebalance"],
} as const;
type Column = keyof typeof COLUMNS;

export const MAX_STATEMENT_BYTES = 2 * 1024 * 1024;
export const MAX_STATEMENT_LINES = 5000;

const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** RFC 4180 rows: quoted fields may hold commas, quotes ("") and line breaks. */
export function csvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], field = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(field); field = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field); rows.push(row); row = []; field = "";
    } else field += ch;
  }
  if (field !== "" || row.length > 0) { row.push(field); rows.push(row); }
  return rows.map((r) => r.map((f) => f.trim()));
}

/** "1,23,456.7", "Rs. 500", "₹1,000.00 Cr" → paise. Empty, "-" and "0" are 0. Null when it is not an amount. */
export function amountPaise(s: string): number | null {
  const t = s.replace(/₹|rs\.?|inr|\s|,/gi, "").replace(/(cr|dr)$/i, "");
  if (t === "" || t === "-") return 0;
  const m = /^(-)?(\d+)(?:\.(\d{1,2}))?$/.exec(t);
  if (!m) return null;
  const paise = Number(m[2]) * 100 + Number((m[3] ?? "").padEnd(2, "0"));
  return Number.isSafeInteger(paise) ? (m[1] ? -paise : paise) : null;
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
/** 05/12/2026, 05-12-26, 2026-12-05, 05-Dec-2026, 5 Dec 2026 → "2026-12-05" (day first, as Indian banks write it). Null if not a date. */
export function statementDate(s: string): string | null {
  const t = s.trim().split(/\s+\d{1,2}:\d{2}/)[0]!; // some banks add the time
  let y: number, mo: number, d: number;
  let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
  if (m) [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  else if ((m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/.exec(t))) [d, mo, y] = [Number(m[1]), Number(m[2]), Number(m[3])];
  else if ((m = /^(\d{1,2})[\s/-]([A-Za-z]{3})[A-Za-z]*[\s/-](\d{2}|\d{4})$/.exec(t))) [d, mo, y] = [Number(m[1]), MONTHS.indexOf(m[2]!.toLowerCase()) + 1, Number(m[3])];
  else return null;
  if (y < 100) y += 2000;
  const iso = `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const check = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(check.getTime()) && check.toISOString().slice(0, 10) === iso ? iso : null;
}

function findHeader(rows: string[][]): { index: number; at: Partial<Record<Column, number>> } | null {
  for (let index = 0; index < Math.min(rows.length, 40); index++) {
    const names = rows[index]!.map(key);
    const at: Partial<Record<Column, number>> = {};
    for (const col of Object.keys(COLUMNS) as Column[]) {
      for (const alias of COLUMNS[col]) {
        const i = names.indexOf(alias);
        if (i !== -1 && !Object.values(at).includes(i)) { at[col] = i; break; }
      }
    }
    if (at.date !== undefined && at.debit !== undefined && at.credit !== undefined) return { index, at };
  }
  return null;
}

/** Reads the whole file, or throws StatementFormatError naming every problem with its line number. */
export function parseStatement(text: string): ParsedStatement {
  const rows = csvRows(text.replace(/^﻿/, ""));
  const header = findHeader(rows);
  if (!header) throw new StatementFormatError(["no header row with a date, a withdrawal (debit) and a deposit (credit) column was found"]);
  if (header.at.balance === undefined) throw new StatementFormatError(["the file has no balance column, so it cannot be checked against the ledger"]);
  const { at } = header;
  const cell = (r: string[], c: Column) => (at[c] === undefined ? "" : r[at[c]!] ?? "");
  const problems: string[] = [];
  const lines: StatementLine[] = [];
  for (let i = header.index + 1; i < rows.length; i++) {
    const r = rows[i]!, lineNo = i + 1;
    if (r.every((f) => f === "") || !/\d/.test(cell(r, "date"))) continue; // blank lines, "Total", notes
    const date = statementDate(cell(r, "date"));
    const debit = amountPaise(cell(r, "debit")), credit = amountPaise(cell(r, "credit")), balance = amountPaise(cell(r, "balance"));
    if (!date) { problems.push(`line ${lineNo}: "${cell(r, "date").slice(0, 20)}" is not a date`); continue; }
    if (debit === null || credit === null || debit < 0 || credit < 0) { problems.push(`line ${lineNo}: the withdrawal or deposit is not an amount`); continue; }
    if (balance === null) { problems.push(`line ${lineNo}: the balance is not an amount`); continue; }
    if (debit > 0 && credit > 0) { problems.push(`line ${lineNo}: both a withdrawal and a deposit`); continue; }
    if (debit === 0 && credit === 0) continue; // "opening balance" and similar rows
    lines.push({ lineNo, date, direction: debit > 0 ? "debit" : "credit", amountPaise: debit || credit, reference: cell(r, "reference").slice(0, 100), narration: cell(r, "narration").slice(0, 500), balancePaise: balance });
  }
  if (lines.length === 0 && problems.length === 0) problems.push("the file has no transactions");
  if (lines.length > MAX_STATEMENT_LINES) problems.push(`at most ${MAX_STATEMENT_LINES} lines in one file`);
  if (problems.length > 0) throw new StatementFormatError(problems);

  // Newest first in some banks' files: put them in date order (the file order within a day is kept).
  if (lines[0]!.date > lines.at(-1)!.date) lines.reverse();
  const signed = (l: StatementLine) => (l.direction === "credit" ? l.amountPaise : -l.amountPaise);
  const openingBalancePaise = lines[0]!.balancePaise! - signed(lines[0]!);
  let running = openingBalancePaise;
  for (const l of lines) {
    running += signed(l);
    if (l.balancePaise !== running) problems.push(`line ${l.lineNo}: the balance does not add up (expected ${running / 100}, the file says ${l.balancePaise! / 100})`);
  }
  if (problems.length > 0) throw new StatementFormatError(problems.slice(0, 20));
  return { lines, periodFrom: lines[0]!.date, periodTo: lines.at(-1)!.date, openingBalancePaise, closingBalancePaise: running };
}

/** Everything in a line that could be the reference a payment or donation was recorded with (UTR, cheque number...). */
export function candidateReferences(l: Pick<StatementLine, "reference" | "narration">): string[] {
  const out = new Set<string>();
  const ref = l.reference.trim().toUpperCase();
  if (ref) out.add(ref);
  for (const t of `${l.reference} ${l.narration}`.toUpperCase().split(/[^A-Z0-9]+/)) if (t.length >= 6) out.add(t);
  return [...out];
}
