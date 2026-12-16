/** Normalisers shared by the roll-list import and student sign-up, so both compare like with like. */

/** "RAVI  Kumar. K" and "k ravi kumar" give the same key: lower case, no punctuation, words sorted. */
export function nameKey(name: string): string {
  return name.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter(Boolean).sort().join(" ");
}

/**
 * The same rule as `normalizeMobile`, for a form's `pattern`, so the browser refuses "12335" before anything is sent.
 * An optional +91, 91 or 0, then 10 digits starting 6-9; spaces and dashes allowed between digits. Written for the
 * browser's `v` flag (hyphens escaped). The test checks it agrees with `normalizeMobile`.
 */
export const MOBILE_PATTERN = String.raw`(?:\+?91|0)?[\s\-]*[6-9](?:[\s\-]*[0-9]){9}`;

const letters = (v: string): string => v.toUpperCase().normalize("NFKD").replace(/[^A-Z]/g, "");

/** True when `word` is in `text` with at most `slips` wrong, missing or extra letters. */
function contains(text: string, word: string, slips: number): boolean {
  let row = new Array<number>(text.length + 1).fill(0); // a match may start anywhere
  for (let i = 1; i <= word.length; i++) {
    const next = [i];
    for (let j = 1; j <= text.length; j++) next[j] = Math.min(row[j - 1]! + (word[i - 1] === text[j - 1] ? 0 : 1), row[j]! + 1, next[j - 1]! + 1);
    row = next;
  }
  return Math.min(...row) <= slips;
}

/** The full words of a name, in capitals. Initials are left out, as people write them differently. */
export const nameWords = (name: string): string[] => name.split(/[\s.]+/).map(letters).filter((w) => w.length >= 3);

/** Every full word of `name` is in one of the `lines`. A long word may have a misread or misspelt letter. False when the name has no full word. */
export function nameInLines(lines: string[], name: string): boolean {
  const words = nameWords(name), in_ = lines.map(letters).filter(Boolean);
  return words.length > 0 && words.every((w) => in_.some((l) => contains(l, w, w.length >= 10 ? 2 : w.length >= 6 ? 1 : 0)));
}

/** Whether a bank account holder's name is not the student's: another person's account, or someone using the student's card. */
export const holderDiffers = (holder: string, student: string): boolean =>
  nameWords(student).length > 0 ? !nameInLines([holder], student) : nameKey(holder) !== nameKey(student);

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

/**
 * The mobile and email a student signs up with. Both are required: messages and one-time codes reach a student by email
 * and in the app only (decisions register: no SMS), so without an email they could not get a code or a payment notice.
 */
export function signupContact(raw: { mobile: string; email: string }): { mobile: string; email: string; problems: string[] } {
  const mobile = normalizeMobile(raw.mobile);
  const email = normalizeEmail(raw.email);
  const problems: string[] = [];
  if (!mobile) problems.push("mobile number is not a valid Indian mobile number");
  if (!email) problems.push("email is required");
  else if (!isEmail(email)) problems.push("email is not valid");
  return { mobile: mobile ?? "", email, problems };
}

/** For reports: shows enough to recognise a row without exposing the whole id. */
export const maskId = (id: string): string => (id.length <= 4 ? "***" : `${id.slice(0, 2)}***${id.slice(-2)}`);
