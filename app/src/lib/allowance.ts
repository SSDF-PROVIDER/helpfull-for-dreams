import type { Db } from "./db-types";
import type { CategoryVersion } from "./categories";
import { CLAIM_STATUSES } from "./claim-status";
import type { ClaimStatus } from "./claim-status";
import type { SupportPeriod } from "./domain";
import { academicYearEnd } from "./lifecycle";
import { currentRuleSet } from "./settings";
import { IST_OFFSET_MS } from "./time";

/**
 * Allowance (issue #37, plan section 3). A category's Max applies per its support period; a student can make several
 * claims in a category up to the period's Max, and there is no yearly cap across categories. Money counts while a claim
 * could still be paid or has been paid, and is released when the claim is rejected, cancelled, expired or returned.
 * A claim counts in the period it was SUBMITTED in.
 */

/** Statuses whose money is RELEASED (not counted against the Max). Every other submitted claim counts. */
export const RELEASED_STATUSES = ["draft", "rejected", "cancelled", "expired", "returned"] as const satisfies readonly ClaimStatus[];
export const COUNTED_STATUSES: readonly ClaimStatus[] = CLAIM_STATUSES.filter((s) => !(RELEASED_STATUSES as readonly string[]).includes(s));

export interface Window { from: Date | null; to: Date | null }
const istStart = (year: number, monthIndex: number): Date => new Date(Date.UTC(year, monthIndex, 1) - IST_OFFSET_MS);

/**
 * The period a claim submitted at `at` falls in, in India time: this calendar month, this semester (half of the academic
 * year), this academic year (it starts in `startMonth`), or all time (one time). A per-incident category has no shared
 * period: each claim is limited by the Max on its own (null).
 */
export function periodWindow(period: SupportPeriod, at: Date, startMonth: number): Window | null {
  const ist = new Date(at.getTime() + IST_OFFSET_MS);
  switch (period) {
    case "monthly": return { from: istStart(ist.getUTCFullYear(), ist.getUTCMonth()), to: istStart(ist.getUTCFullYear(), ist.getUTCMonth() + 1) };
    case "per_year": { const end = academicYearEnd(at, startMonth); return { from: istStart(end - 1, startMonth - 1), to: istStart(end, startMonth - 1) }; }
    case "per_semester": {
      const startYear = academicYearEnd(at, startMonth) - 1;
      const first = istStart(startYear, startMonth - 1), middle = istStart(startYear, startMonth - 1 + 6), last = istStart(startYear, startMonth - 1 + 12);
      return at < middle ? { from: first, to: middle } : { from: middle, to: last };
    }
    case "one_time": return { from: null, to: null };
    case "per_incident": return null;
  }
}

export interface Allowance { maxPaise: number; usedPaise: number; leftPaise: number; window: Window | null }

/** What a student has used of a category's Max in the period `now` falls in (their own claims only). */
export async function allowanceFor(
  db: Db, studentPersonId: string, category: Pick<CategoryVersion, "categoryId" | "maxPaise" | "supportPeriod">, now: Date, opts: { exceptClaimId?: string } = {},
): Promise<Allowance> {
  const window = periodWindow(category.supportPeriod, now, (await currentRuleSet(db)).values.academic_year_start_month);
  if (!window) return { maxPaise: category.maxPaise, usedPaise: 0, leftPaise: category.maxPaise, window };
  const { rows } = await db.query<{ used: string }>(
    `SELECT COALESCE(SUM(COALESCE(c.amount_approved_paise, c.amount_requested_paise)), 0) AS used
       FROM claims c JOIN category_versions v ON v.id = c.category_version_id
      WHERE c.student_person_id = $1 AND v.category_id = $2 AND c.submitted_at IS NOT NULL AND c.status = ANY($3)
        AND ($4::timestamptz IS NULL OR c.submitted_at >= $4) AND ($5::timestamptz IS NULL OR c.submitted_at < $5)
        AND ($6::uuid IS NULL OR c.id <> $6)`,
    [studentPersonId, category.categoryId, COUNTED_STATUSES, window.from, window.to, opts.exceptClaimId ?? null],
  );
  const used = Number(rows[0]!.used);
  return { maxPaise: category.maxPaise, usedPaise: used, leftPaise: Math.max(0, category.maxPaise - used), window };
}

/** The same for every category in the list, keyed by category id (for the home page). */
export async function allowanceForAll(db: Db, studentPersonId: string, categories: Pick<CategoryVersion, "categoryId" | "maxPaise" | "supportPeriod">[], now: Date): Promise<Map<string, Allowance>> {
  return new Map(await Promise.all(categories.map(async (c) => [c.categoryId, await allowanceFor(db, studentPersonId, c, now)] as const)));
}
