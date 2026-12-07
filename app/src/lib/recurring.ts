import type { Pool } from "pg";
import { periodWindow } from "./allowance";
import { appendAudit } from "./audit";
import { getCategoryVersion, versionForNewClaim } from "./categories";
import { CategoryError } from "./categories";
import { attachDocument, getDraftView, saveDraft, submitDraft } from "./claim-form";
import { getClaim } from "./claims";
import type { Claim } from "./claims";
import type { ClaimStatus } from "./claim-status";
import { getKeys } from "./crypto";
import type { Keys } from "./crypto";
import type { Db } from "./db-types";
import { DomainError } from "./domain-error";
import { rupeesText } from "./money";
import { notify } from "./notifications";
import type { RequestCtx } from "./request-context";
import { currentRuleSet } from "./settings";
import { istDate } from "./time";
import { withTransaction } from "./tx";
import type { Scanner } from "./virus-scan";
import { isCourseCategory } from "./domain";

/**
 * Recurring monthly claims (issue #75, plan v0 section 3: hostel, mess, bus pass, internet).
 *
 * - After a first month's reimbursement in a monthly category is approved, the student turns on "repeat monthly". It runs
 *   to the end of the semester it was turned on in.
 * - Each later month the student is reminded, and CONFIRMS with that month's receipt (bill number, date, the file and the
 *   amount): a new reimbursement claim, linked to the repeat. Nothing is claimed without the confirmation.
 * - The same amount as the first month is approved automatically (unless the fraud checks flag it, or it needs a second
 *   approver); a different amount goes through normal approval (routing, #39).
 * - It stops on any change of the student's status, when the category is retired, at the end of the semester, or when
 *   the student turns it off. A stopped repeat is never started again; the student turns on a new one.
 */
export class RecurringError extends DomainError {
  constructor(code: "invalid" | "not_found" | "not_allowed" | "already_on" | "stopped" | "already_confirmed", message: string) {
    super(code, message, { invalid: 400, not_found: 404, not_allowed: 409, already_on: 409, stopped: 409, already_confirmed: 409 }[code]);
  }
}

/** India-time month of `d`, YYYY-MM. */
export const istMonth = (d: Date): string => istDate(d).slice(0, 7);

/** A first month counts once it is approved: approved automatically or by a person, and on its way to being paid or paid. */
const APPROVED: readonly ClaimStatus[] = ["auto_approved", "approved", "waiting_for_funds", "ready_to_pay", "paid_unconfirmed", "paid", "settled"];

export interface Recurring {
  id: string; studentPersonId: string; categoryId: string; firstClaimId: string; amountPaise: number; until: Date;
  lastConfirmedMonth: string; lastClaimId: string; status: "active" | "stopped"; stopReason: string | null; startedAt: Date; stoppedAt: Date | null;
}
interface Row {
  id: string; student_person_id: string; category_id: string; first_claim_id: string; amount_paise: string; until: Date; last_confirmed_month: string;
  last_claim_id: string; status: "active" | "stopped"; stop_reason: string | null; started_at: Date; stopped_at: Date | null;
}
const toRecurring = (r: Row): Recurring => ({
  id: r.id, studentPersonId: r.student_person_id, categoryId: r.category_id, firstClaimId: r.first_claim_id, amountPaise: Number(r.amount_paise), until: r.until,
  lastConfirmedMonth: r.last_confirmed_month, lastClaimId: r.last_claim_id, status: r.status, stopReason: r.stop_reason, startedAt: r.started_at, stoppedAt: r.stopped_at,
});

async function getRecurring(db: Db, id: string, lock = false): Promise<Recurring | null> {
  const r = (await db.query<Row>(`SELECT * FROM recurring_claims WHERE id = $1${lock ? " FOR UPDATE" : ""}`, [id])).rows[0];
  return r ? toRecurring(r) : null;
}

/** The student's repeats, active first. */
export async function recurringOf(db: Db, studentPersonId: string): Promise<Recurring[]> {
  const { rows } = await db.query<Row>("SELECT * FROM recurring_claims WHERE student_person_id = $1 ORDER BY status, started_at DESC", [studentPersonId]);
  return rows.map(toRecurring);
}

const studentStatus = async (db: Db, personId: string) =>
  (await db.query<{ status: string }>("SELECT status FROM students WHERE person_id = $1", [personId])).rows[0]?.status ?? null;

/** Stops a repeat (in the caller's transaction) and tells the student, unless they stopped it themselves. */
async function stop(db: Db, r: Recurring, reason: string, now: Date, keys: Keys, o: { byStudent?: boolean } = {}): Promise<void> {
  await db.query("UPDATE recurring_claims SET status = 'stopped', stop_reason = $2, stopped_at = $3 WHERE id = $1 AND status = 'active'", [r.id, reason, now]);
  await appendAudit(db, { actorPersonId: o.byStudent ? r.studentPersonId : null, actorRole: o.byStudent ? "student" : "system", action: "recurring.stopped", entityType: "recurring_claim", entityId: r.id, reason }, keys);
  if (!o.byStudent) {
    const ref = (await getClaim(db, r.firstClaimId))!.ref;
    await notify(db, { personId: r.studentPersonId, template: "recurring.stopped", vars: { claim: ref, reason }, dedupeKey: `recurring.stopped:${r.id}` }, now);
  }
}

/** Why an active repeat must stop now, or null: the student is no longer active, the category is retired, or the semester is over. */
async function whyStop(db: Db, r: Recurring, now: Date): Promise<string | null> {
  const status = await studentStatus(db, r.studentPersonId);
  if (status !== "active") return `the student's status is now ${status ?? "unknown"}`;
  try {
    await versionForNewClaim(db, r.categoryId, "reimbursement");
  } catch (e) {
    if (e instanceof CategoryError) return e.code === "retired" ? "the category was retired" : "the category no longer takes these claims";
    throw e;
  }
  if (now >= r.until) return "the semester has ended";
  return null;
}

/** After the first month is approved, the student turns on "repeat monthly" for it, up to the end of the semester. */
export async function startRecurring(pool: Pool, p: { studentPersonId: string; claimId: string }, now = new Date(), keys: Keys = getKeys()): Promise<Recurring> {
  return withTransaction(pool, async (db) => {
    const c = await getClaim(db, p.claimId, { lock: true });
    if (!c || c.studentPersonId !== p.studentPersonId) throw new RecurringError("not_found", "Unknown claim");
    if (c.claimType !== "reimbursement") throw new RecurringError("not_allowed", "Only a reimbursement can repeat monthly");
    if (!APPROVED.includes(c.status)) throw new RecurringError("not_allowed", "A claim can repeat monthly once its first month is approved");
    if ((await db.query("SELECT 1 FROM claims WHERE id = $1 AND recurring_claim_id IS NOT NULL", [c.id])).rows.length > 0) throw new RecurringError("not_allowed", "This claim is already a month of a repeat");
    const version = (await getCategoryVersion(db, c.categoryVersionId))!;
    let current;
    try {
      current = await versionForNewClaim(db, version.categoryId, "reimbursement");
    } catch (e) {
      if (e instanceof CategoryError) throw new RecurringError("not_allowed", e.message);
      throw e;
    }
    if (current.supportPeriod !== "monthly" || current.emergency || isCourseCategory(current)) throw new RecurringError("not_allowed", "Only a monthly category (hostel, mess, bus pass, internet) can repeat monthly");
    if ((await studentStatus(db, c.studentPersonId)) !== "active") throw new RecurringError("not_allowed", "Only an active student can turn on a monthly repeat");
    const until = periodWindow("per_semester", now, (await currentRuleSet(db)).values.academic_year_start_month)!.to!;
    const amountPaise = c.amountApprovedPaise ?? c.amountRequestedPaise!;
    try {
      const id = (await db.query<{ id: string }>(
        `INSERT INTO recurring_claims (student_person_id, category_id, first_claim_id, amount_paise, until, last_confirmed_month, last_claim_id, started_at)
         VALUES ($1,$2,$3,$4,$5,$6,$3,$7) RETURNING id`,
        [c.studentPersonId, version.categoryId, c.id, amountPaise, until, istMonth(c.submittedAt ?? now), now],
      )).rows[0]!.id;
      await appendAudit(db, { actorPersonId: p.studentPersonId, actorRole: "student", action: "recurring.started", entityType: "recurring_claim", entityId: id, reason: `${c.ref} Rs ${rupeesText(amountPaise)} monthly until ${istDate(until)}` }, keys);
      return (await getRecurring(db, id))!;
    } catch (e) {
      if ((e as { code?: string }).code === "23505") throw new RecurringError("already_on", "A monthly repeat is already on in this category");
      throw e;
    }
  });
}

/** The student turns the repeat off. */
export async function stopRecurring(pool: Pool, p: { studentPersonId: string; recurringId: string }, now = new Date(), keys: Keys = getKeys()): Promise<void> {
  await withTransaction(pool, async (db) => {
    const r = await getRecurring(db, p.recurringId, true);
    if (!r || r.studentPersonId !== p.studentPersonId) throw new RecurringError("not_found", "Unknown monthly repeat");
    if (r.status !== "active") throw new RecurringError("stopped", "This monthly repeat is already off");
    await stop(db, r, "turned off by the student", now, keys, { byStudent: true });
  });
}

/** Any change of a student's status stops their repeats. Call in the transaction that changes it. */
export async function stopRecurringForStudent(db: Db, studentPersonId: string, newStatus: string, now: Date, keys: Keys): Promise<void> {
  const { rows } = await db.query<Row>("SELECT * FROM recurring_claims WHERE student_person_id = $1 AND status = 'active' FOR UPDATE", [studentPersonId]);
  for (const r of rows) await stop(db, toRecurring(r), `the student's status is now ${newStatus}`, now, keys);
}

export interface ConfirmInput {
  studentPersonId: string; recurringId: string;
  /** This month's receipt. */
  file: Buffer; billNumber: string; billDate: string; amountPaise: number;
  declarationVersion: string; accepted: boolean;
}

/**
 * The student confirms this month with its receipt: this month's claim is made and submitted. The same amount as the
 * first month is approved automatically; a different amount waits for an approver. Once a month.
 */
export async function confirmMonth(pool: Pool, p: ConfirmInput, ctx: RequestCtx = {}, now = new Date(), deps: { scanner?: Scanner } = {}, keys: Keys = getKeys()): Promise<Claim> {
  if (!Number.isSafeInteger(p.amountPaise) || p.amountPaise <= 0) throw new RecurringError("invalid", "The amount must be a positive whole number of paise");
  const month = istMonth(now);
  // Checked (and stopped if it must) first, in its own transaction, so a stop is kept even though this confirmation is refused.
  const r = await withTransaction(pool, async (db) => {
    const r = await getRecurring(db, p.recurringId, true);
    if (!r || r.studentPersonId !== p.studentPersonId) throw new RecurringError("not_found", "Unknown monthly repeat");
    if (r.status !== "active") return r;
    const why = await whyStop(db, r, now);
    if (why) { await stop(db, r, why, now, keys); return { ...r, status: "stopped" as const, stopReason: why }; }
    return r;
  });
  if (r.status !== "active") throw new RecurringError("stopped", `This monthly repeat has stopped: ${r.stopReason}`);
  if (month <= r.lastConfirmedMonth) throw new RecurringError("already_confirmed", `${month} is already confirmed`);

  const first = (await getDraftView(pool, r.firstClaimId, p.studentPersonId)).details;
  const existing = (await pool.query<{ id: string; status: ClaimStatus }>(
    "SELECT id, status FROM claims WHERE recurring_claim_id = $1 AND recurring_month = $2 AND status NOT IN ('cancelled', 'expired')", [r.id, month],
  )).rows[0];
  if (existing && existing.status !== "draft") throw new RecurringError("already_confirmed", `${month} is already confirmed`);
  // A confirmation that failed part way left this month's draft: it is used again.
  const fields = { amountPaise: p.amountPaise, purpose: `${first.purpose} (${month})`.slice(0, 500), billNumber: p.billNumber, vendor: first.vendor, billDate: p.billDate };
  const view = existing
    ? await saveDraft(pool, { studentPersonId: p.studentPersonId, claimId: existing.id, ...fields }, now, keys)
    : await saveDraft(pool, { studentPersonId: p.studentPersonId, categoryId: r.categoryId, claimType: "reimbursement", ...fields }, now, keys);
  if (!existing) {
    try {
      await pool.query("UPDATE claims SET recurring_claim_id = $2, recurring_month = $3 WHERE id = $1", [view.claim.id, r.id, month]);
    } catch (e) {
      if ((e as { code?: string }).code === "23505") throw new RecurringError("already_confirmed", `${month} is already being confirmed`);
      throw e;
    }
  }
  await attachDocument(pool, { studentPersonId: p.studentPersonId, claimId: view.claim.id, file: p.file }, ctx, now, deps, keys);
  const claim = await submitDraft(pool, { claimId: view.claim.id, studentPersonId: p.studentPersonId, declarationVersion: p.declarationVersion, accepted: p.accepted }, now, keys);
  await withTransaction(pool, async (db) => {
    await db.query("UPDATE recurring_claims SET last_confirmed_month = $2, last_claim_id = $3 WHERE id = $1 AND status = 'active'", [r.id, month, claim.id]);
    await appendAudit(db, { actorPersonId: p.studentPersonId, actorRole: "student", action: "recurring.confirmed", entityType: "recurring_claim", entityId: r.id, reason: `${month} ${claim.ref} Rs ${rupeesText(p.amountPaise)}` }, keys);
  });
  return claim;
}

/**
 * For routing: a month of a repeat claimed at the same amount as its first month (approved automatically, unless something
 * else stops that). Null when the claim is not a month of a repeat.
 */
export async function recurringSameAmount(db: Db, claim: Claim): Promise<boolean | null> {
  const r = (await db.query<{ amount_paise: string }>(
    "SELECT r.amount_paise FROM claims c JOIN recurring_claims r ON r.id = c.recurring_claim_id WHERE c.id = $1", [claim.id],
  )).rows[0];
  return r ? Number(r.amount_paise) === claim.amountRequestedPaise : null;
}

export interface RecurringReport { reminded: number; stopped: number; failed: number }

/** Daily: stops repeats that must stop, and reminds students of this month's confirmation (once a month). */
export async function runRecurringClaims(pool: Pool, now = new Date(), keys: Keys = getKeys(), o: { studentPersonIds?: string[] } = {}): Promise<RecurringReport> {
  const report: RecurringReport = { reminded: 0, stopped: 0, failed: 0 };
  const month = istMonth(now);
  const { rows } = await pool.query<{ id: string }>(
    "SELECT id FROM recurring_claims WHERE status = 'active' AND ($1::uuid[] IS NULL OR student_person_id = ANY($1)) ORDER BY started_at LIMIT 5000", [o.studentPersonIds ?? null],
  );
  for (const { id } of rows) {
    await withTransaction(pool, async (db) => {
      const r = await getRecurring(db, id, true);
      if (!r || r.status !== "active") return;
      const why = await whyStop(db, r, now);
      if (why) { await stop(db, r, why, now, keys); report.stopped++; return; }
      if (month <= r.lastConfirmedMonth) return;
      const c = (await getClaim(db, r.firstClaimId))!;
      if (await notify(db, { personId: r.studentPersonId, template: "recurring.to_confirm", vars: { claim: c.ref, amount: rupeesText(r.amountPaise), month }, dedupeKey: `recurring.to_confirm:${r.id}:${month}` }, now)) report.reminded++;
    }).catch((e: unknown) => {
      console.error(`recurring claim ${id} failed:`, e instanceof Error ? e.message : e);
      report.failed++;
    });
  }
  return report;
}
