import type { Pool } from "pg";
import type { Db } from "./db-types";
import { appendAudit } from "./audit";
import { getKeys } from "./crypto";
import type { Keys } from "./crypto";
import { LIFECYCLE_STATUSES } from "./domain";
import { notify, notifyRole } from "./notifications";
import { getFields } from "./personal-data";
import { currentRuleSet } from "./settings";
import type { RuleValues } from "./settings";
import { IST_OFFSET_MS, DAY_MS, istDate } from "./time";
import { withTransaction } from "./tx";

/**
 * Student lifecycle (issue #31, plan section 2). The academic year starts in June [default] and is named
 * by the year it ENDS: November 2026 is academic year 2027 (2026-27). A student with passing year Y:
 *   - is ACTIVE until the academic year ending Y is over (the rollover on 1 June Y);
 *   - then GRADUATED, and may still claim through the academic year ending Y + 3 [default window];
 *   - then EXPIRED: no new claims, open bills and course proofs still due, record and ID kept.
 * An admin can keep a student active (backlog) for one more year with a reason, from the list shown before
 * the rollover. Suspended and dropped-out students are never changed by the lifecycle.
 * Status follows the dates, so a year-back (a later passing year) brings a graduate back to ACTIVE.
 */
export type LifecycleStatus = (typeof LIFECYCLE_STATUSES)[number];
const MANAGED: readonly string[] = LIFECYCLE_STATUSES;
/** The "allowances reset" notice goes out only this soon after a rollover, so switching on mid-year announces nothing. */
export const ALLOWANCE_NOTICE_DAYS = 30;

/** The academic year containing this moment, named by the year it ends (Indian calendar). */
export function academicYearEnd(now: Date, startMonth = 6): number {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  const year = ist.getUTCFullYear();
  return ist.getUTCMonth() + 1 >= startMonth ? year + 1 : year;
}

export const academicYearLabel = (end: number): string => `${end - 1}-${String(end).slice(2)}`;

/** The instant the academic year ending `end` begins (midnight India time on the 1st of the start month). */
export const academicYearStart = (end: number, startMonth = 6): Date => new Date(Date.UTC(end - 1, startMonth - 1, 1) - IST_OFFSET_MS);

/** When the status should be, from the dates alone. */
export function desiredStatus(effectiveEnd: number, currentEnd: number, windowYears: number): LifecycleStatus {
  if (effectiveEnd >= currentEnd) return "active";
  return currentEnd <= effectiveEnd + windowYears ? "graduated" : "expired";
}

const rulesOf = async (db: Db) => (await currentRuleSet(db)).values;

/** Passing year, or the year an admin kept the student active through, whichever is later. */
export async function effectiveEndYear(db: Db, personId: string): Promise<number | null> {
  const { rows } = await db.query<{ e: number }>(
    `SELECT GREATEST(s.passing_year, COALESCE(MAX(r.extended_to) FILTER (WHERE r.decision = 'keep_active'), 0)) AS e
       FROM students s LEFT JOIN graduation_reviews r USING (person_id) WHERE s.person_id = $1 GROUP BY s.person_id, s.passing_year`, [personId]);
  return rows[0]?.e ?? null;
}

export async function statusFor(db: Db, passingYear: number, now: Date): Promise<LifecycleStatus> {
  const r = await rulesOf(db);
  return desiredStatus(passingYear, academicYearEnd(now, r.academic_year_start_month), r.graduate_claim_window_years);
}

export interface ClaimState { eligible: boolean; status: string; reason?: string; claimsUntilAcademicYearEnd?: number }

/**
 * Can this student start a new claim right now? Computed from the dates (not only the stored status), so the
 * window closes on time even before the daily job has run. Used by the real-time claim checks.
 */
export async function studentClaimState(db: Db, personId: string, now = new Date()): Promise<ClaimState> {
  const s = (await db.query<{ status: string; passing_year: number }>("SELECT status, passing_year FROM students WHERE person_id = $1", [personId])).rows[0];
  if (!s) return { eligible: false, status: "none", reason: "not a student" };
  if (s.status === "suspended" || s.status === "dropped_out") return { eligible: false, status: s.status, reason: `account is ${s.status.replace("_", " ")}` };
  const r = await rulesOf(db);
  const end = await effectiveEndYear(db, personId);
  const E = academicYearEnd(now, r.academic_year_start_month);
  const until = (end ?? s.passing_year) + r.graduate_claim_window_years;
  if (E > until) return { eligible: false, status: "expired", reason: "the claim window after graduation has ended", claimsUntilAcademicYearEnd: until };
  return { eligible: true, status: desiredStatus(end ?? s.passing_year, E, r.graduate_claim_window_years), claimsUntilAcademicYearEnd: until };
}

export interface SweepReport { graduated: number; expired: number; reactivated: number; unchanged: number }
type Ctx = { ip?: string | null; device?: string | null; requestId?: string | null };

async function applyChange(db: Db, personId: string, from: string, to: LifecycleStatus, E: number, r: RuleValues, keys: Keys, now: Date, actor: string | null, ctx: Ctx) {
  await db.query("UPDATE students SET status = $2 WHERE person_id = $1", [personId, to]);
  await (await import("./recurring")).stopRecurringForStudent(db, personId, to, now, keys); // any status change stops monthly repeats (#75)
  await appendAudit(db, { actorPersonId: actor, actorRole: actor ? "admin" : null, action: "student.status_changed", entityType: "student", entityId: personId, reason: `${from} -> ${to} (academic year ${academicYearLabel(E)})`, ip: ctx.ip, device: ctx.device, requestId: ctx.requestId }, keys);
  if (to === "graduated") {
    const end = (await effectiveEndYear(db, personId)) ?? E;
    await notify(db, { personId, template: "student.graduated", vars: { until: String(end + r.graduate_claim_window_years) }, dedupeKey: `graduated-${end}` }, now);
  } else if (to === "expired") {
    await notify(db, { personId, template: "student.expired", dedupeKey: `expired-${E}` }, now);
  }
}

/**
 * Brings every student's status in line with the dates: ACTIVE to GRADUATED at the rollover, GRADUATED to
 * EXPIRED when the window ends, and back again after a year-back. Safe to run any number of times: a second
 * run changes nothing. `only` limits it to some students (for one-off corrections and tests).
 */
export async function sweepLifecycle(pool: Pool, now = new Date(), opts: { only?: string[]; keys?: Keys } = {}): Promise<SweepReport> {
  const keys = opts.keys ?? getKeys();
  const r = await rulesOf(pool);
  const E = academicYearEnd(now, r.academic_year_start_month);
  const { rows } = await pool.query<{ person_id: string; status: string; effective_end: number }>(
    `SELECT s.person_id, s.status, GREATEST(s.passing_year, COALESCE(MAX(x.extended_to) FILTER (WHERE x.decision = 'keep_active'), 0)) AS effective_end
       FROM students s LEFT JOIN graduation_reviews x USING (person_id)
      WHERE s.status = ANY($1) ${opts.only ? "AND s.person_id = ANY($2)" : ""} GROUP BY s.person_id, s.status, s.passing_year`,
    opts.only ? [MANAGED, opts.only] : [MANAGED],
  );
  const report: SweepReport = { graduated: 0, expired: 0, reactivated: 0, unchanged: 0 };
  for (const row of rows) {
    const want = desiredStatus(row.effective_end, E, r.graduate_claim_window_years);
    if (want === row.status) { report.unchanged++; continue; }
    await withTransaction(pool, async (db) => {
      const cur = (await db.query<{ status: string }>("SELECT status FROM students WHERE person_id = $1 FOR UPDATE", [row.person_id])).rows[0];
      if (!cur || cur.status !== row.status) return; // changed meanwhile (suspended, or another worker got there first)
      await applyChange(db, row.person_id, row.status, want, E, r, keys, now, null, {});
    });
    if (want === "graduated") report.graduated++;
    else if (want === "expired") report.expired++;
    else report.reactivated++;
  }
  return report;
}

/** Re-checks one student, for example right after their passing year changed. Runs in the caller's transaction. */
export async function reconcileStudent(db: Db, personId: string, now = new Date(), keys: Keys = getKeys()): Promise<{ from: string; to: LifecycleStatus } | null> {
  const s = (await db.query<{ status: string }>("SELECT status FROM students WHERE person_id = $1 FOR UPDATE", [personId])).rows[0];
  if (!s || !MANAGED.includes(s.status)) return null;
  const r = await rulesOf(db);
  const E = academicYearEnd(now, r.academic_year_start_month);
  const want = desiredStatus((await effectiveEndYear(db, personId))!, E, r.graduate_claim_window_years);
  if (want === s.status) return null;
  await applyChange(db, personId, s.status, want, E, r, keys, now, null, {});
  return { from: s.status, to: want };
}

// ---------- the graduation review list (admin) ----------
export interface ReviewItem { personId: string; studentId: string | null; name: string | null; passingYear: number; decision: "graduate" | "keep_active" | null; reason: string | null }
export interface ReviewList { academicYear: string; academicYearEnd: number; rolloverAt: Date; items: ReviewItem[] }

/** Active students whose last year is the current academic year (they graduate at the next rollover), including those an admin has already decided on. */
export async function graduationReviewList(db: Db, now = new Date(), keys: Keys = getKeys()): Promise<ReviewList> {
  const r = await rulesOf(db);
  const E = academicYearEnd(now, r.academic_year_start_month);
  const { rows } = await db.query<{ person_id: string; passing_year: number }>(
    `SELECT s.person_id, s.passing_year FROM students s LEFT JOIN graduation_reviews x USING (person_id)
       JOIN person_keys pk ON pk.person_id = s.person_id AND pk.wrapped_key IS NOT NULL   -- erased students have nothing left to review
      WHERE s.status = 'active' GROUP BY s.person_id, s.passing_year
     HAVING GREATEST(s.passing_year, COALESCE(MAX(x.extended_to) FILTER (WHERE x.decision = 'keep_active'), 0)) = $1
         OR COALESCE(bool_or(x.academic_year_end = $1), false)   -- already decided this year: stays on the list so the decision can be seen and changed
      ORDER BY s.person_id`, [E]);
  const items: ReviewItem[] = [];
  for (const row of rows) {
    const f = await getFields(db, row.person_id, ["student_id", "name"], keys);
    const d = (await db.query<{ decision: "graduate" | "keep_active"; reason: string | null }>("SELECT decision, reason FROM graduation_reviews WHERE person_id = $1 AND academic_year_end = $2", [row.person_id, E])).rows[0];
    items.push({ personId: row.person_id, studentId: f.student_id, name: f.name, passingYear: row.passing_year, decision: d?.decision ?? null, reason: d?.reason ?? null });
  }
  return { academicYear: academicYearLabel(E), academicYearEnd: E, rolloverAt: academicYearStart(E + 1, r.academic_year_start_month), items };
}

export class LifecycleError extends Error {
  constructor(public code: "reason_required" | "not_in_list" | "nothing_to_decide", message: string, public personIds: string[] = []) {
    super(message);
    this.name = "LifecycleError";
  }
}

/**
 * Admin decisions on the list. "graduate" confirms the student graduates at the rollover (also the default
 * for anyone not listed). "keep_active" needs a reason and keeps the student active through one more academic
 * year, for example for backlogs. All decisions are applied together or not at all.
 */
export async function decideGraduation(
  pool: Pool, p: { adminId: string; decisions: { personId: string; decision: "graduate" | "keep_active"; reason?: string }[] }, ctx: Ctx = {}, now = new Date(), keys: Keys = getKeys(),
): Promise<{ graduate: number; keepActive: number }> {
  if (p.decisions.length === 0) throw new LifecycleError("nothing_to_decide", "No decisions given");
  const missingReason = p.decisions.filter((d) => d.decision === "keep_active" && !d.reason?.trim()).map((d) => d.personId);
  if (missingReason.length > 0) throw new LifecycleError("reason_required", "Keeping a student active needs a reason", missingReason);
  return withTransaction(pool, async (db) => {
    const list = await graduationReviewList(db, now, keys);
    const inList = new Set(list.items.map((i) => i.personId));
    const notListed = p.decisions.filter((d) => !inList.has(d.personId)).map((d) => d.personId);
    if (notListed.length > 0) throw new LifecycleError("not_in_list", "Some students are not on this year's list", notListed);
    let graduate = 0, keepActive = 0;
    for (const d of p.decisions) {
      const keep = d.decision === "keep_active";
      await db.query(
        `INSERT INTO graduation_reviews (person_id, academic_year_end, decision, reason, extended_to, decided_by, decided_at) VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (person_id, academic_year_end) DO UPDATE SET decision = $3, reason = $4, extended_to = $5, decided_by = $6, decided_at = $7`,
        [d.personId, list.academicYearEnd, d.decision, keep ? d.reason!.trim().slice(0, 500) : null, keep ? list.academicYearEnd + 1 : null, p.adminId, now],
      );
      await appendAudit(db, { actorPersonId: p.adminId, actorRole: "admin", action: "graduation.decision", entityType: "student", entityId: d.personId, reason: keep ? `keep active: ${d.reason!.trim()}` : "graduate at the rollover", ip: ctx.ip, device: ctx.device, requestId: ctx.requestId }, keys);
      keep ? keepActive++ : graduate++;
    }
    return { graduate, keepActive };
  });
}

// ---------- yearly notices ----------
async function once(db: Db, key: string, now: Date): Promise<boolean> {
  return (await db.query("INSERT INTO lifecycle_markers (key, done_at) VALUES ($1, $2) ON CONFLICT DO NOTHING RETURNING key", [key, now])).rows.length > 0;
}

export interface NoticeReport { graduationWarnings: number; adminNotified: number; allowanceResets: number; openBillReminders: number }

/**
 * Yearly notices, each sent once: the graduation review reminder (admins) and the graduation notice (final-year
 * students) during the 30 days before the rollover, and the allowance reset notice just after it.
 */
export async function sendLifecycleNotices(pool: Pool, now = new Date()): Promise<NoticeReport> {
  const r = await rulesOf(pool);
  const E = academicYearEnd(now, r.academic_year_start_month);
  const rollover = academicYearStart(E + 1, r.academic_year_start_month);
  const report: NoticeReport = { graduationWarnings: 0, adminNotified: 0, allowanceResets: 0, openBillReminders: 0 };

  if (now >= new Date(rollover.getTime() - r.graduation_review_days_before * DAY_MS)) {
    await withTransaction(pool, async (db) => {
      if (!(await once(db, `grad-warning-${E}`, now))) return;
      const list = await graduationReviewList(db, now);
      for (const i of list.items) {
        if (await notify(db, { personId: i.personId, template: "student.graduation_warning", vars: { date: istDate(rollover), years: r.graduate_claim_window_years }, dedupeKey: `grad-warning-${E}` }, now)) report.graduationWarnings++;
        // Open bills and course proofs: the student and whoever approved each claim are reminded (#71).
        const open = await (await import("./bills")).openBillsOf(db, i.personId); // loaded here: bills.ts depends on claims.ts, which depends on this file
        if (open.length === 0) continue;
        await notify(db, { personId: i.personId, template: "bills.open_before_graduation", vars: { date: istDate(rollover), count: open.length, claims: open.map((o) => o.ref).join(", ") }, dedupeKey: `grad-bills-${E}` }, now);
        for (const o of open) for (const a of o.approvers) {
          if (await notify(db, { personId: a, template: "bills.student_graduating", vars: { claim: o.ref, date: istDate(rollover) }, dedupeKey: `grad-bills-${E}:${o.id}` }, now)) report.openBillReminders++;
        }
      }
      report.adminNotified = await notifyRole(db, "admin", { template: "admin.graduation_review", vars: { count: list.items.length, date: istDate(rollover) }, dedupeKey: `grad-review-${E}` }, now);
    });
  }

  // Only shortly after a rollover, so switching the app on in the middle of a year does not announce a reset.
  const started = academicYearStart(E, r.academic_year_start_month);
  if (now.getTime() - started.getTime() <= ALLOWANCE_NOTICE_DAYS * DAY_MS) {
    await withTransaction(pool, async (db) => {
      if (!(await once(db, `allowance-reset-${E}`, now))) return;
      const { rows } = await db.query<{ person_id: string }>("SELECT person_id FROM students WHERE status IN ('active', 'graduated')");
      for (const s of rows) if (await notify(db, { personId: s.person_id, template: "allowance.reset", vars: { year: academicYearLabel(E) }, dedupeKey: `allowance-reset-${E}` }, now)) report.allowanceResets++;
    });
  }
  return report;
}
