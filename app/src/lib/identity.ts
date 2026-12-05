/** Normalisers shared by the roll-list import and student sign-up, so both compare like with like. */

/** "RAVI  Kumar. K" and "k ravi kumar" give the same key: lower case, no punctuation, words sorted. */
export function nameKey(name: string): string {
  return name.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter(Boolean).sort().join(" ");
}

/** Indian mobile number as 10 digits, or null when it isn't one. Accepts +91, 91 and 0 prefixes. */
export function normalizeMobile(raw: string): string | null {
  let d = raw.replace(/\D/g, "");
  if (d.length === 12 && d.startsWith("91")) d = d.slice(2);
  else if (d.length === 11 && d.startsWith("0")) d = d.slice(1);
  return /^[6-9]\d{9}$/.test(d) ? d : null;
}

/**
 * The second secret is a date of birth or an admission number. Dates are turned into
 * yyyy-mm-dd (accepting dd/mm/yyyy, dd-mm-yyyy, dd.mm.yyyy, yyyy-mm-dd); anything else
 * is compared lower-case without spaces.
 */
export function normalizeSecret(raw: string): string {
  const s = raw.trim();
  const dmy = s.match(/^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{4})$/);
  const ymd = s.match(/^(\d{4})[/.\-](\d{1,2})[/.\-](\d{1,2})$/);
  const pad = (n: string) => n.padStart(2, "0");
  if (dmy) return `${dmy[3]}-${pad(dmy[2]!)}-${pad(dmy[1]!)}`;
  if (ymd) return `${ymd[1]}-${pad(ymd[2]!)}-${pad(ymd[3]!)}`;
  return s.toLowerCase().replace(/\s+/g, "");
}

export const normalizeEmail = (raw: string): string => raw.trim().toLowerCase();
export const isEmail = (s: string): boolean => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s);

/** For reports: shows enough to recognise a row without exposing the whole id. */
export const maskId = (id: string): string => (id.length <= 4 ? "***" : `${id.slice(0, 2)}***${id.slice(-2)}`);
