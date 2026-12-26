import type { Pool } from "pg";
import { z } from "zod";
import { appendAudit } from "./audit";
import { getCategoryVersion, versionForNewClaim } from "./categories";
import { CANCELLABLE, STATUS_LABELS, TIMERS, actorMayMove, canMove, isTimed } from "./claim-status";
import type { ClaimStatus } from "./claim-status";
import { getKeys } from "./crypto";
import type { Keys } from "./crypto";
import type { Db } from "./db-types";
import type { ClaimType } from "./domain";
import { DomainError } from "./domain-error";
import { poolSummary, release, sourceBalances } from "./ledger";
import { academicYearEnd, studentClaimState } from "./lifecycle";
import { nextReference } from "./references";
import { ruleSetVersion, stampRuleVersion } from "./settings";
import { deadlineAfterDays } from "./time";
import { withTransaction } from "./tx";

/**
 * Claims and their status machine (issue #40). Every status change goes through `transition`, inside the caller's
 * transaction: it locks the claim, refuses a move that is not on the map (claim-status.ts) or not this actor's to
 * make, writes the timeline event and the audit row, and starts or stops the status's clock. The database refuses
 * an off-map move as well. Other features (routing, approval, payment, bills) call `transition` with their move.
 */
export class ClaimError extends DomainError {
  constructor(code: "not_found" | "illegal_move" | "not_your_move" | "not_eligible" | "incomplete", message: string) {
    super(code, message, { not_found: 404, illegal_move: 409, not_your_move: 403, not_eligible: 403, incomplete: 400 }[code]);
  }
}

export type StaffRole = "approver" | "sponsor" | "admin" | "volunteer";
export type Actor = { kind: "student"; personId: string } | { kind: "staff"; personId: string; role: StaffRole } | { kind: "system" };
const actorRole = (a: Actor) => (a.kind === "staff" ? a.role : a.kind);
const actorPerson = (a: Actor) => (a.kind === "system" ? null : a.personId);

export interface Claim {
  id: string; ref: string; studentPersonId: string; categoryVersionId: string; claimType: ClaimType;
  amountRequestedPaise: number | null; amountApprovedPaise: number | null; status: ClaimStatus; ruleVersion: number;
  academicYearEnd: number | null; createdAt: Date; submittedAt: Date | null; statusChangedAt: Date; timerDueAt: Date | null; timerTo: ClaimStatus | null;
}
interface Row {
  id: string; ref: string; student_person_id: string; category_version_id: string; claim_type: ClaimType;
  amount_requested_paise: string | null; amount_approved_paise: string | null; status: ClaimStatus; rule_version: number;
  academic_year_end: number | null; created_at: Date; submitted_at: Date | null; status_changed_at: Date; timer_due_at: Date | null; timer_to: ClaimStatus | null;
}
const num = (v: string | null) => (v === null ? null : Number(v));
const toClaim = (r: Row): Claim => ({
  id: r.id, ref: r.ref, studentPersonId: r.student_person_id, categoryVersionId: r.category_version_id, claimType: r.claim_type,
  amountRequestedPaise: num(r.amount_requested_paise), amountApprovedPaise: num(r.amount_approved_paise), status: r.status, ruleVersion: r.rule_version,
  academicYearEnd: r.academic_year_end, createdAt: r.created_at, submittedAt: r.submitted_at, statusChangedAt: r.status_changed_at, timerDueAt: r.timer_due_at, timerTo: r.timer_to,
});

/** An id that could be a claim's. Anything else (a typo in an address, a made-up value) is simply not a claim: never a server error. */
export const isClaimId = (id: string): boolean => z.string().uuid().safeParse(id).success;

export async function getClaim(db: Db, id: string, opts: { lock?: boolean } = {}): Promise<Claim | null> {
  if (!isClaimId(id)) return null;
  const r = (await db.query<Row>(`SELECT * FROM claims WHERE id = $1${opts.lock ? " FOR UPDATE" : ""}`, [id])).rows[0];
  return r ? toClaim(r) : null;
}

/** The clock for a status, from the claim's own rule version (so a later settings change never moves it). */
async function timerFor(db: Db, status: ClaimStatus, ruleVersion: number, now: Date): Promise<{ dueAt: Date; to: ClaimStatus } | null> {
  if (!isTimed(status)) return null;
  const rules = await ruleSetVersion(db, ruleVersion);
  if (!rules) throw new Error(`rule version ${ruleVersion} is missing`);
  const t = TIMERS[status];
  return { dueAt: deadlineAfterDays(now, rules.values[t.setting]), to: t.to };
}

/** Decisions on a claim: each saves the money free in the pool at that moment (requirements v1.1, FR-14). */
export const DECISION_STATUSES: readonly ClaimStatus[] = ["auto_approved", "approved", "partly_approved", "awaiting_second_approval", "rejected", "deferred"];

async function writeEvent(db: Db, claimId: string, from: ClaimStatus | null, to: ClaimStatus, actor: Actor, reason: string | null, now: Date, keys: Keys): Promise<void> {
  const free = DECISION_STATUSES.includes(to) ? (await poolSummary(db)).availablePaise : null;
  await db.query(
    "INSERT INTO claim_events (claim_id, kind, from_status, to_status, actor_person_id, actor_role, reason, occurred_at, pool_free_paise) VALUES ($1,'status',$2,$3,$4,$5,$6,$7,$8)",
    [claimId, from, to, actorPerson(actor), actorRole(actor), reason, now, free],
  );
  await appendAudit(db, { actorPersonId: actorPerson(actor), actorRole: actorRole(actor), action: `claim.${to}`, entityType: "claim", entityId: claimId, reason: from ? `${from} -> ${to}${reason ? `: ${reason}` : ""}` : reason }, keys);
}

/** Entering one of these gives any money set aside for the claim back to the pool (#61). */
export const RELEASES_RESERVATION: readonly ClaimStatus[] = ["cancelled", "expired", "waiting_for_funds"];
/**
 * Closing a claim that was paid in part (a course on institute dates whose proof never came, v1.1) gives back what was
 * still set aside for it. Unlike the list above, a deduction already taken off its payment stays taken: that money was paid.
 */
const CLOSE_RELEASES_ONLY: readonly ClaimStatus[] = ["returned", "adjusted", "written_off"];

/** A student starts a claim. It is a DRAFT (expires after the draft days) under the category's current version. */
export async function createDraft(
  pool: Pool, p: { studentPersonId: string; categoryId: string; claimType: ClaimType; amountRequestedPaise?: number | null }, now = new Date(), keys: Keys = getKeys(),
): Promise<Claim> {
  if (p.amountRequestedPaise != null && (!Number.isSafeInteger(p.amountRequestedPaise) || p.amountRequestedPaise <= 0)) throw new ClaimError("incomplete", "The amount must be more than zero");
  return withTransaction(pool, async (db) => {
    const state = await studentClaimState(db, p.studentPersonId, now);
    if (!state.eligible) throw new ClaimError("not_eligible", `You cannot claim now: ${state.reason}`);
    const version = await versionForNewClaim(db, p.categoryId, p.claimType, now);
    const ruleVersion = await stampRuleVersion(db);
    const timer = await timerFor(db, "draft", ruleVersion, now);
    const r = (await db.query<Row>(
      `INSERT INTO claims (ref, student_person_id, category_version_id, claim_type, amount_requested_paise, rule_version, created_at, status_changed_at, timer_due_at, timer_to)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$7,$8,$9) RETURNING *`,
      [await nextReference(db, "claim", now), p.studentPersonId, version.id, p.claimType, p.amountRequestedPaise ?? null, ruleVersion, now, timer?.dueAt ?? null, timer?.to ?? null],
    )).rows[0]!;
    await writeEvent(db, r.id, null, "draft", { kind: "student", personId: p.studentPersonId }, null, now, keys);
    return toClaim(r);
  });
}

/**
 * The one way a claim changes status. Runs inside the caller's transaction (call it together with whatever the move
 * means: a reservation, a payment...). Throws, changing nothing, when the move is not on the map or not the actor's.
 */
export async function transition(
  db: Db, p: { claimId: string; to: ClaimStatus; actor: Actor; reason?: string | null; expectFrom?: ClaimStatus; timer?: { dueAt: Date; to: ClaimStatus } },
  now = new Date(), keys: Keys = getKeys(),
): Promise<{ claim: Claim; from: ClaimStatus }> {
  const c = await getClaim(db, p.claimId, { lock: true });
  if (!c) throw new ClaimError("not_found", "Unknown claim");
  if (p.actor.kind === "student" && c.studentPersonId !== p.actor.personId) throw new ClaimError("not_found", "Unknown claim"); // never reveal another student's claim
  if (p.expectFrom && c.status !== p.expectFrom) throw new ClaimError("illegal_move", `This claim is now "${STATUS_LABELS[c.status]}"`);
  if (!canMove(c.status, p.to)) throw new ClaimError("illegal_move", `A claim cannot go from "${STATUS_LABELS[c.status]}" to "${STATUS_LABELS[p.to]}"`);
  if (!actorMayMove(p.actor.kind, c.status, p.to)) throw new ClaimError("not_your_move", p.actor.kind === "student" ? "Only the fund can make this change" : "Only the student can make this change");

  let ruleVersion = c.ruleVersion;
  const sets: string[] = ["status = $2", "status_changed_at = $3"];
  const vals: unknown[] = [c.id, p.to, now];
  // A student's step out of a timed status (submitting a draft, answering a question, accepting a part approval) is refused once its
  // time is up, even before the timer job has moved the claim on. Cancelling stays possible.
  if (p.actor.kind === "student" && p.to !== "cancelled" && isTimed(c.status) && c.timerDueAt && c.timerDueAt <= now) {
    throw new ClaimError("illegal_move", c.status === "draft" ? "This draft has expired. Please start a new claim." : "The time for this has passed.");
  }
  if (p.to === "submitted") {
    if (c.amountRequestedPaise === null) throw new ClaimError("incomplete", "Enter the amount before submitting");
    const state = await studentClaimState(db, c.studentPersonId, now);
    if (!state.eligible) throw new ClaimError("not_eligible", `You cannot claim now: ${state.reason}`);
    await versionForNewClaim(db, (await getCategoryVersion(db, c.categoryVersionId))!.categoryId, c.claimType, now); // the category may have been retired (or closed), or stopped allowing this kind of claim
    // The claim is judged by the rules in force when it is submitted, and counts in that academic year.
    ruleVersion = await stampRuleVersion(db);
    const rules = (await ruleSetVersion(db, ruleVersion))!;
    vals.push(now, academicYearEnd(now, rules.values.academic_year_start_month), ruleVersion);
    sets.push(`submitted_at = $${vals.length - 2}`, `academic_year_end = $${vals.length - 1}`, `rule_version = $${vals.length}`);
  }
  const timer = p.timer ?? await timerFor(db, p.to, ruleVersion, now); // a deferred claim's date is the decider's
  vals.push(timer?.dueAt ?? null, timer?.to ?? null);
  sets.push(`timer_due_at = $${vals.length - 1}`, `timer_to = $${vals.length}`);
  const r = (await db.query<Row>(`UPDATE claims SET ${sets.join(", ")} WHERE id = $1 RETURNING *`, vals)).rows[0]!;
  // Money set aside for this claim goes back to the pool when it stops waiting to be paid.
  if (RELEASES_RESERVATION.includes(p.to)) {
    const held = (await sourceBalances(db, "claim", c.id)).reserved ?? 0;
    if (held > 0) await release(db, { amountPaise: held, sourceType: "claim", sourceId: c.id, ref: c.ref, createdBy: actorPerson(p.actor), memo: `claim ${p.to}` }, now);
    await (await import("./recovery")).undoTakings(db, c.id, now); // a deduction taken from it is owed again (#73)
  } else if (CLOSE_RELEASES_ONLY.includes(p.to)) {
    const held = (await sourceBalances(db, "claim", c.id)).reserved ?? 0;
    if (held > 0) await release(db, { amountPaise: held, sourceType: "claim", sourceId: c.id, ref: c.ref, createdBy: actorPerson(p.actor), memo: `claim ${p.to}: the part not paid` }, now);
  }
  await writeEvent(db, c.id, c.status, p.to, p.actor, p.reason ?? null, now, keys);
  await (await import("./assignment")).afterTransition(db, c.id, c.status, p.to, now);
  // Back in review after an appeal or an answer: whatever it matches by now (its bill may have been used on a newer claim, or a
  // document came with the answer) is recorded for the approver.
  if (p.to === "appealed" || (c.status === "info_requested" && p.to === "awaiting_approver")) await (await import("./fraud")).recordHitsForReview(db, c.id, now);
  return { claim: toClaim(r), from: c.status };
}

/**
 * Staff notes on a claim, oldest first: the bill clock (#71, #72) and the follow-up of money not accounted for (#73),
 * with who wrote each. Not shown to the student, who sees the status timeline only.
 */
export async function claimNotes(db: Db, claimId: string): Promise<{ at: Date; kind: string; by: string; text: string }[]> {
  const { rows } = await db.query<{ occurred_at: Date; kind: string; actor_role: string; actor_person_id: string | null; reason: string | null }>(
    "SELECT occurred_at, kind, actor_role, actor_person_id, reason FROM claim_events WHERE claim_id = $1 AND kind <> 'status' ORDER BY id", [claimId],
  );
  return rows.map((r) => ({ at: r.occurred_at, kind: r.kind, by: r.actor_role === "system" ? "system" : `${r.actor_role} ${r.actor_person_id}`, text: r.reason ?? "" }));
}

/** transition in its own database transaction. */
export const moveClaim = (pool: Pool, p: Parameters<typeof transition>[1], now = new Date(), keys: Keys = getKeys()) =>
  withTransaction(pool, (db) => transition(db, p, now, keys));

/**
 * The bare move from draft to submitted, WITHOUT the fraud checks and without the bill key: for tests and tools only. A student's
 * submit goes through `submitDraft` (claim-form.ts), which does both; a test guards that nothing else in the app calls this.
 */
export const submitClaim = (pool: Pool, p: { claimId: string; studentPersonId: string }, now = new Date(), keys: Keys = getKeys()) =>
  moveClaim(pool, { claimId: p.claimId, to: "submitted", actor: { kind: "student", personId: p.studentPersonId }, expectFrom: "draft" }, now, keys);

/** The student cancels, any time before a payment is recorded. */
export async function cancelClaim(pool: Pool, p: { claimId: string; studentPersonId: string; reason?: string | null }, now = new Date(), keys: Keys = getKeys()): Promise<Claim> {
  return withTransaction(pool, async (db) => {
    const c = await getClaim(db, p.claimId, { lock: true });
    if (!c || c.studentPersonId !== p.studentPersonId) throw new ClaimError("not_found", "Unknown claim");
    if (!CANCELLABLE.includes(c.status)) throw new ClaimError("illegal_move", "This claim can no longer be cancelled: a payment has been recorded or it is closed");
    // In a bank batch (#68) the money may already be on its way.
    const inBatch = await db.query("SELECT 1 FROM payment_batch_items WHERE claim_id = $1 AND status = 'exported'", [c.id]);
    if (inBatch.rows.length > 0) throw new ClaimError("illegal_move", "This claim is being paid and can no longer be cancelled");
    // A course part already paid (a normal course's part 1, or an earlier institute date) means it is being paid: no cancelling.
    const paid = await db.query("SELECT 1 FROM payments WHERE claim_id = $1 AND status <> 'returned'", [c.id]);
    if (paid.rows.length > 0) throw new ClaimError("illegal_move", "This claim can no longer be cancelled: part of it has been paid");
    return (await transition(db, { claimId: c.id, to: "cancelled", actor: { kind: "student", personId: p.studentPersonId }, reason: p.reason?.trim().slice(0, 500) || null }, now, keys)).claim;
  });
}

export interface TimerReport { moved: number; skipped: number; failed: number }

/**
 * Moves every claim whose clock has run out (draft and information requests expire, an unanswered part approval
 * is cancelled, a claim waiting for funds expires). Decided from the stored deadline, so it catches up after
 * downtime, and a second run changes nothing. Each claim is its own transaction; one locked elsewhere waits for
 * the next run.
 */
export async function runClaimTimers(pool: Pool, now = new Date(), keys: Keys = getKeys(), hooks: { onMoved?: (db: Db, c: Claim, from: ClaimStatus) => Promise<void> } = {}): Promise<TimerReport> {
  const due = (await pool.query<{ id: string }>("SELECT id FROM claims WHERE timer_due_at <= $1 ORDER BY timer_due_at LIMIT 1000", [now])).rows;
  const report: TimerReport = { moved: 0, skipped: 0, failed: 0 };
  for (const { id } of due) {
    // One claim that cannot move (a bug, a broken record) is counted and logged; it never stops the others.
    const moved = await withTransaction(pool, async (db) => {
      const r = (await db.query<{ timer_to: ClaimStatus | null; timer_due_at: Date | null; status: ClaimStatus }>(
        "SELECT status, timer_to, timer_due_at FROM claims WHERE id = $1 FOR UPDATE SKIP LOCKED", [id],
      )).rows[0];
      if (!r || !r.timer_to || !r.timer_due_at || r.timer_due_at > now) return false; // locked, or moved since
      const { claim, from } = await transition(db, { claimId: id, to: r.timer_to, actor: { kind: "system" }, reason: `time limit passed (${STATUS_LABELS[r.status]})` }, now, keys);
      await hooks.onMoved?.(db, claim, from);
      return true;
    }).catch((e: unknown) => {
      console.error(`claim timer failed for ${id}:`, e instanceof Error ? e.message : e);
      return null;
    });
    report[moved === null ? "failed" : moved ? "moved" : "skipped"]++;
  }
  return report;
}

export interface TimelineItem { at: Date; from: ClaimStatus | null; to: ClaimStatus; label: string; by: string; reason: string | null }

/**
 * The claim's timeline. A student sees only their own claim and never who decided it: staff are shown as
 * "Approver" (plan section 9). Staff see the role and the person id.
 */
export async function claimTimeline(db: Db, claimId: string, viewer: { kind: "student"; personId: string } | { kind: "staff" }): Promise<TimelineItem[]> {
  const c = await getClaim(db, claimId);
  if (!c || (viewer.kind === "student" && c.studentPersonId !== viewer.personId)) throw new ClaimError("not_found", "Unknown claim");
  const { rows } = await db.query<{ occurred_at: Date; from_status: ClaimStatus | null; to_status: ClaimStatus; actor_role: string; actor_person_id: string | null; reason: string | null }>(
    "SELECT occurred_at, from_status, to_status, actor_role, actor_person_id, reason FROM claim_events WHERE claim_id = $1 AND kind = 'status' ORDER BY id", [claimId],
  );
  return rows.map((r) => ({
    at: r.occurred_at, from: r.from_status, to: r.to_status, label: STATUS_LABELS[r.to_status], reason: r.reason,
    by: viewer.kind === "student"
      ? r.actor_role === "student" ? "You" : r.actor_role === "system" ? "System" : "Approver"
      : r.actor_role === "system" ? "system" : `${r.actor_role} ${r.actor_person_id}`,
  }));
}
