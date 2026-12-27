import { DAY_MS, istDate } from "./time";

/**
 * Review cycles (requirements v1.1, section 7: "founder-configured category application windows, caps and review
 * cycles; emergency requests may remain open"). A category may be reviewed on a cycle instead of claim by claim:
 * its routine claims wait and reach the approvers together on the review day. An Emergency category never has one.
 *
 * - weekly: every week on a weekday (1 = Monday ... 7 = Sunday);
 * - fortnightly: every other week on a weekday (the weeks counted from Monday 5 January 1970, so the cycle never
 *   shifts when the category is edited);
 * - monthly: on a day of the month (1 to 28, so every month has it).
 *
 * A claim sent ON a review day is reviewed that day. Pure: no database, so the screens use it as well.
 */
export const REVIEW_CYCLES = ["weekly", "fortnightly", "monthly"] as const;
export type ReviewCycle = (typeof REVIEW_CYCLES)[number];

/** The days each cycle allows. */
export const REVIEW_DAYS: Record<ReviewCycle, { min: number; max: number }> = {
  weekly: { min: 1, max: 7 }, fortnightly: { min: 1, max: 7 }, monthly: { min: 1, max: 28 },
};
export const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"] as const;
/** The Monday the fortnights are counted from (day 4 after 1 January 1970, a Thursday). */
const FIRST_MONDAY_DAY = 4;

/** What is wrong with a cycle and its day, in plain words. Empty means fine. No cycle needs no day. */
export function reviewCycleProblems(cycle: unknown, day: unknown): string[] {
  if (cycle === null || cycle === undefined || cycle === "") return day === null || day === undefined || day === "" ? [] : ["review day: only with a review cycle"];
  if (!REVIEW_CYCLES.includes(cycle as ReviewCycle)) return [`review cycle: choose one of ${REVIEW_CYCLES.join(", ")}, or none`];
  const r = REVIEW_DAYS[cycle as ReviewCycle];
  if (typeof day !== "number" || !Number.isInteger(day) || day < r.min || day > r.max) {
    return [cycle === "monthly" ? `review day: a day of the month, ${r.min} to ${r.max}` : `review day: a weekday, ${r.min} (Monday) to ${r.max} (Sunday)`];
  }
  return [];
}

/** "every Monday", "every other Friday", "on day 5 of each month". */
export function reviewCycleWords(cycle: ReviewCycle, day: number | null): string {
  if (cycle === "monthly") return `on day ${day ?? "?"} of each month`;
  const name = day ? WEEKDAYS[day - 1] : "?";
  return cycle === "weekly" ? `every ${name}` : `every other ${name}`;
}

const dayNumber = (isoDay: string): number => Math.floor(Date.parse(`${isoDay}T00:00:00Z`) / DAY_MS);
const fromDayNumber = (n: number): string => new Date(n * DAY_MS).toISOString().slice(0, 10);
/** 1 = Monday ... 7 = Sunday. */
const weekdayOf = (n: number): number => ((n + 3) % 7) + 1;

/** The first review day on or after `fromDay` (an India date, YYYY-MM-DD). */
export function nextReviewDay(cycle: ReviewCycle, day: number, fromDay: string): string {
  const start = dayNumber(fromDay);
  for (let n = start; n < start + 62; n++) {
    const iso = fromDayNumber(n);
    if (cycle === "monthly" ? Number(iso.slice(8, 10)) === day : weekdayOf(n) === day && (cycle === "weekly" || Math.floor((n - FIRST_MONDAY_DAY) / 7) % 2 === 0)) return iso;
  }
  throw new Error(`no review day found for ${cycle} ${day}`);
}

/**
 * The day a routine claim of this category goes to the approvers, when that is after today; null when it goes now
 * (no cycle, an Emergency, or its review day has come). `sentAt` is when the claim was sent.
 */
export function heldUntil(category: { reviewCycle?: ReviewCycle | null; reviewDay?: number | null; emergency: boolean }, sentAt: Date, now: Date): string | null {
  if (category.emergency || !category.reviewCycle || !category.reviewDay) return null;
  const on = nextReviewDay(category.reviewCycle, category.reviewDay, istDate(sentAt));
  return istDate(now) < on ? on : null;
}
