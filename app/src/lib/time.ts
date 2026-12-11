/**
 * Time in India (plan section 15 and risk #25): deadlines and quiet hours are counted on the Indian
 * calendar, not UTC, otherwise "day 14" would end at 5:30 AM. India has no daylight saving, so a
 * fixed +05:30 offset is exact. Instants are always stored as timestamptz (an absolute moment).
 */
export const MINUTE_MS = 60_000;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;
export const IST_OFFSET_MS = 330 * MINUTE_MS;

/** The Indian calendar date, as yyyy-mm-dd. */
export const istDate = (d: Date): string => new Date(d.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);

/** A YYYY-MM-DD date a person typed for something that already happened (money received, a payment made). */
export function pastDateProblem(label: string, value: string, now: Date): string | null {
  const d = /^\d{4}-\d{2}-\d{2}$/.test(value ?? "") ? new Date(`${value}T00:00:00Z`) : null;
  if (!d || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) return `${label}: YYYY-MM-DD`;
  return value > istDate(now) ? `${label}: cannot be in the future` : null;
}

/** India-time month of `d`, YYYY-MM. */
export const istMonth = (d: Date): string => istDate(d).slice(0, 7);

/** The Indian date and time, as yyyy-mm-dd hh:mm (for messages; minutes are enough). */
export const istDateTime = (d: Date): string => new Date(d.getTime() + IST_OFFSET_MS).toISOString().slice(0, 16).replace("T", " ");

/** The Indian calendar day a YYYY-MM-DD string names, as [start, end) instants; null when it is not a real date. */
export function istDayRange(value: string): { from: Date; to: Date } | null {
  const d = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T00:00:00Z`) : null;
  if (!d || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) return null;
  const from = new Date(d.getTime() - IST_OFFSET_MS);
  return { from, to: new Date(from.getTime() + DAY_MS) };
}

/** Midnight at the start of the Indian calendar day containing d. */
export function startOfIstDay(d: Date): Date {
  const shifted = new Date(d.getTime() + IST_OFFSET_MS);
  shifted.setUTCHours(0, 0, 0, 0);
  return new Date(shifted.getTime() - IST_OFFSET_MS);
}

/** Start of the Indian day that is n days after the day containing d. */
export const addIstDays = (d: Date, n: number): Date => new Date(startOfIstDay(d).getTime() + n * DAY_MS);

/**
 * The moment a "within N days" deadline passes: the end of the Indian calendar day N days after `from`.
 * Day 14 of an advance paid at any time on the 1st ends at midnight India time on the 15th (not 5:30 AM).
 */
export const deadlineAfterDays = (from: Date, days: number): Date => addIstDays(from, days + 1);

/**
 * The last day something is still allowed when it expires at `deadline` (a start-of-day instant, see deadlineAfterDays),
 * as a date in words in India time, for example "15 September 2026". Used for "your draft is kept until ...".
 */
export const lastDayBefore = (deadline: Date): string =>
  new Date(deadline.getTime() - 1).toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Kolkata" });

export const istHour = (d: Date): number => new Date(d.getTime() + IST_OFFSET_MS).getUTCHours();
/** 0 = Sunday ... 6 = Saturday, on the Indian calendar. */
export const istWeekday = (d: Date): number => new Date(d.getTime() + IST_OFFSET_MS).getUTCDay();

/** Quiet hours for reminders: 9 PM to 8 AM India time (plan section 10). */
export const QUIET_START_HOUR = 21;
export const QUIET_END_HOUR = 8;
export const isQuietHours = (d: Date): boolean => istHour(d) >= QUIET_START_HOUR || istHour(d) < QUIET_END_HOUR;

/** The next 8:00 AM India time at or after d (d itself if it is not in quiet hours). */
export function nextQuietEnd(d: Date): Date {
  if (!isQuietHours(d)) return d;
  const eight = new Date(startOfIstDay(d).getTime() + QUIET_END_HOUR * HOUR_MS);
  return eight > d ? eight : new Date(eight.getTime() + DAY_MS);
}
