import type { Pool } from "pg";
import { isCourseClaim } from "./domain";
import { eligibleApprovers, OPEN_QUEUE } from "./approvers";
import { appendAudit } from "./audit";
import { getCategoryVersion } from "./categories";
import { getClaim } from "./claims";
import type { ClaimStatus } from "./claim-status";
import { getKeys } from "./crypto";
import type { Keys } from "./crypto";
import type { Db } from "./db-types";
import { notify, notifyRole } from "./notifications";
import { getFields } from "./personal-data";
import { DAY_MS, HOUR_MS, istDate, istWeekday, startOfIstDay } from "./time";
import { heldUntil } from "./review-cycles";
import { withTransaction } from "./tx";

/**
 * The assignment engine and response times (issue #48, plan v0 section 5).
 *
 * - A claim waiting for an approver (AWAITING APPROVER, or FLAGGED, routed to an approver) and an advance's bill waiting to
 *   be verified (BILL SUBMITTED) is given ROUND-ROBIN to an eligible approver (approvers.ts `eligibleApprovers`: active, in
 *   term, limit at least the amount, room under today's cap, no conflict, health-cleared for a health claim): the one given
 *   a claim longest ago. A claim is assigned as soon as it is routed; the `claim-assignment` job assigns the rest.
 * - Nobody eligible: a claim goes to the sponsors (a routing decision `sponsor`, reason `no_approver`), and they are told.
 *   A bill nobody can take stays with the sponsors, who may verify it too, and they are told.
 * - Response time: an Emergency 8 WORKING hours (Monday to Saturday, 9 AM to 6 PM India time), and every eligible approver
 *   is told (SMS); anything else 3 days. The approver is reminded near the end; past it the claim goes to an approver who
 *   has not had it yet (or the sponsors), and the sponsors are alerted.
 * - Each approver with a queue gets a daily summary.
 * Every assignment is kept in `claim_assignments`.
 */

/** Statuses an approver works on, and so are assigned. */
export const ASSIGNABLE: readonly ClaimStatus[] = ["awaiting_approver", "flagged", "bill_submitted", "awaiting_second_approval", "appealed"];

/** Who gave a claim's first approval (the person who sent it to AWAITING 2ND APPROVAL last): never its second approver (#50). */
export async function firstApprover(db: Db, claimId: string): Promise<string | null> {
  return (await db.query<{ actor_person_id: string | null }>(
    "SELECT actor_person_id FROM claim_events WHERE claim_id = $1 AND kind = 'status' AND to_status = 'awaiting_second_approval' ORDER BY id DESC LIMIT 1", [claimId],
  )).rows[0]?.actor_person_id ?? null;
}
/** Response times. */
export const EMERGENCY_WORKING_HOURS = 8;
export const NORMAL_RESPONSE_DAYS = 3;
/** Working time, India time: Monday to Saturday, 9 AM to 6 PM. */
export const WORK_START_HOUR = 9;
export const WORK_END_HOUR = 18;
/** The approver is reminded this long before the response time ends. */
export const NEAR_EMERGENCY_MS = 2 * HOUR_MS;
export const NEAR_NORMAL_MS = DAY_MS;

/** `hours` of working time after `from` (Monday to Saturday, 9 AM to 6 PM India time). */
export function addWorkingHours(from: Date, hours: number): Date {
  let left = hours * HOUR_MS;
  let t = from.getTime();
  for (;;) {
    const day = startOfIstDay(new Date(t)).getTime();
    const open = day + WORK_START_HOUR * HOUR_MS, close = day + WORK_END_HOUR * HOUR_MS;
    if (istWeekday(new Date(t)) === 0 || t >= close) { t = day + DAY_MS + WORK_START_HOUR * HOUR_MS; continue; } // Sunday, or after hours: the next morning
    if (t < open) t = open;
    if (left <= close - t) return new Date(t + left);
    left -= close - t;
    t = day + DAY_MS + WORK_START_HOUR * HOUR_MS;
  }
}

/** When the response time of a claim assigned at `now` ends. */
export const responseDue = (emergency: boolean, now: Date): Date =>
  emergency ? addWorkingHours(now, EMERGENCY_WORKING_HOURS) : new Date(now.getTime() + NORMAL_RESPONSE_DAYS * DAY_MS);

export type EndReason = "decided" | "response_time" | "unavailable" | "conflict";

/** Ends the claim's open assignment (if any). Clears the claim's assignee. */
export async function endAssignment(db: Db, claimId: string, reason: EndReason, now: Date): Promise<string | null> {
  const r = (await db.query<{ approver_person_id: string }>(
    "UPDATE claim_assignments SET ended_at = $2, end_reason = $3 WHERE claim_id = $1 AND ended_at IS NULL RETURNING approver_person_id", [claimId, now, reason],
  )).rows[0];
  await db.query("UPDATE claims SET assigned_approver_id = NULL, assigned_at = NULL WHERE id = $1", [claimId]);
  return r?.approver_person_id ?? null;
}

/**
 * Approvers who let this claim's response time pass in its current step (since its last status change, a reply to a
 * request for information aside): it goes to someone else. Who decided an earlier step (approved the claim, say) may
 * still verify its bill.
 */
export async function lateAssignees(db: Db, claimId: string): Promise<string[]> {
  return (await db.query<{ approver_person_id: string }>(
    `SELECT DISTINCT a.approver_person_id FROM claim_assignments a
      WHERE a.claim_id = $1 AND a.end_reason = 'response_time'
        AND a.assigned_at >= COALESCE((SELECT max(e.occurred_at) FROM claim_events e WHERE e.claim_id = $1 AND e.kind = 'status'
                                         AND NOT (e.from_status = 'info_requested' AND e.to_status = 'awaiting_approver')), '-infinity')`, [claimId],
  )).rows.map((r) => r.approver_person_id);
}

const latestRoute = async (db: Db, claimId: string) =>
  (await db.query<{ route: string }>("SELECT route FROM claim_routing WHERE claim_id = $1 ORDER BY id DESC LIMIT 1", [claimId])).rows[0]?.route ?? null;

export type Assigned = { to: "approver"; approverPersonId: string; dueAt: Date } | { to: "sponsor" } | { to: "none" };

/**
 * Assigns one claim, in the caller's transaction (it locks the claim). Does nothing to a claim that is already assigned,
 * is not waiting for an approver, or was routed to a sponsor. `exclude`: approvers who may not have it (who had it before).
 * `noFallback`: when nobody is eligible, leave it for the job (which sends it to the sponsors) rather than doing so now.
 */
export async function assignClaim(db: Db, claimId: string, now: Date, keys: Keys, o: { exclude?: string[]; noFallback?: boolean } = {}): Promise<Assigned> {
  const c = await getClaim(db, claimId, { lock: true });
  if (!c || !ASSIGNABLE.includes(c.status)) return { to: "none" };
  if ((await db.query("SELECT 1 FROM claims WHERE id = $1 AND assigned_approver_id IS NOT NULL", [c.id])).rows.length > 0) return { to: "none" };
  const isBill = c.status === "bill_submitted", isSecond = c.status === "awaiting_second_approval", isAppeal = c.status === "appealed";
  const category = (await getCategoryVersion(db, c.categoryVersionId))!;
  // A course's second approval and appeal are the sponsors' (#54).
  if ((isSecond || isAppeal) && isCourseClaim(c, category)) return { to: "none" };
  if (!isBill && !isSecond && !isAppeal && (await latestRoute(db, c.id)) !== "approver") return { to: "none" };
  // A category reviewed on a cycle: a new claim waits for its review day (this job assigns it then). Never an Emergency.
  if (!isBill && !isSecond && !isAppeal && c.submittedAt && heldUntil(category, c.submittedAt, now)) return { to: "none" };
  const amountPaise = c.amountApprovedPaise ?? c.amountRequestedPaise ?? 0;
  const exclude = new Set(o.exclude ?? []);
  const first = isSecond ? await firstApprover(db, c.id) : null;
  if (first) exclude.add(first); // the same person never gives both approvals
  if (isAppeal) for (const p of await (await import("./appeals")).priorDeciders(db, c.id)) exclude.add(p); // an appeal never goes back to who decided (#51)
  const eligible = (await eligibleApprovers(db, { amountPaise, studentPersonId: c.studentPersonId, health: category.health }, now)).filter((p) => !exclude.has(p));

  if (eligible.length === 0) {
    if (o.noFallback) return { to: "none" };
    // A bill or a second approval is tried again on every pass (an approver may become free); the sponsors, who may
    // also give it, are told once each time it starts waiting.
    if ((isBill || isSecond || isAppeal) && (await db.query(
      `SELECT 1 FROM claim_events e WHERE e.claim_id = $1 AND e.kind = 'assignment' AND e.reason LIKE 'no approver%'
          AND e.occurred_at >= (SELECT max(x.occurred_at) FROM claim_events x WHERE x.claim_id = $1 AND x.kind = 'status')`, [c.id],
    )).rows.length > 0) return { to: "sponsor" };
    if (!isBill && !isSecond && !isAppeal) {
      await db.query(
        "INSERT INTO claim_routing (claim_id, route, reasons, second_approval, rule_version, autos_before, decided_at) SELECT claim_id, 'sponsor', ARRAY['no_approver'], second_approval, rule_version, autos_before, $2 FROM claim_routing WHERE claim_id = $1 ORDER BY id DESC LIMIT 1",
        [c.id, now],
      );
    }
    await db.query("INSERT INTO claim_events (claim_id, kind, actor_role, reason, occurred_at) VALUES ($1,'assignment','system',$2,$3)", [c.id, "no approver available: sent to the sponsors", now]);
    await notifyRole(db, "sponsor", { template: isBill ? "bill.no_approver" : isSecond ? "claim.second_no_approver" : isAppeal ? "claim.appeal_no_approver" : "claim.no_approver", vars: { claim: c.ref }, dedupeKey: `assign.no_approver:${c.id}:${now.getTime()}` }, now);
    return { to: "sponsor" };
  }

  // Round-robin: the eligible approver given a claim longest ago (never first).
  const next = (await db.query<{ person_id: string }>(
    "SELECT person_id FROM approvers WHERE person_id = ANY($1) ORDER BY last_assigned_at NULLS FIRST, created_at, person_id LIMIT 1 FOR UPDATE", [eligible],
  )).rows[0]!.person_id;
  const dueAt = responseDue(category.emergency, now);
  await db.query("UPDATE claims SET assigned_approver_id = $2, assigned_at = $3 WHERE id = $1", [c.id, next, now]);
  await db.query("UPDATE approvers SET last_assigned_at = $2 WHERE person_id = $1", [next, now]);
  await db.query("INSERT INTO claim_assignments (claim_id, approver_person_id, assigned_at, due_at) VALUES ($1,$2,$3,$4)", [c.id, next, now, dueAt]);
  const name = (await getFields(db, next, ["name"], keys).catch(() => ({ name: null }))).name ?? "an approver";
  await db.query("INSERT INTO claim_events (claim_id, kind, actor_role, reason, occurred_at) VALUES ($1,'assignment','system',$2,$3)", [c.id, `assigned to ${name}`, now]);
  await appendAudit(db, { actorPersonId: null, actorRole: "system", action: "claim.assigned", entityType: "claim", entityId: c.id, subjectPersonId: next, reason: `due ${dueAt.toISOString()}` }, keys);

  await notify(db, { personId: next, template: isBill ? "bill.to_verify" : isSecond ? "claim.second_approval" : isAppeal ? "claim.appeal_assigned" : "claim.assigned", vars: { claim: c.ref, due: dueWords(dueAt) }, dedupeKey: `assigned:${c.id}:${now.getTime()}` }, now);
  if (category.emergency && !isBill && !isSecond && !isAppeal) {
    // Emergency: every approver who could take it is also told (SMS), once, so whoever is free can help.
    for (const p of eligible) await notify(db, { personId: p, template: "emergency.claim_to_approvers", vars: { claim: c.ref }, dedupeKey: `emergency.claim_to_approvers:${c.id}` }, now);
  }
  return { to: "approver", approverPersonId: next, dueAt };
}

/**
 * After any status change (in the same transaction): a claim leaving the approver's hands ends its assignment; one coming
 * back from a request for information keeps its approver, whose response time starts again.
 */
export async function afterTransition(db: Db, claimId: string, from: ClaimStatus, to: ClaimStatus, now: Date): Promise<void> {
  if ((await db.query("SELECT 1 FROM claim_assignments WHERE claim_id = $1 AND ended_at IS NULL", [claimId])).rows.length === 0) {
    // The approver who asked is no longer available (their claims were handed back): the answer goes to another one now.
    // A deferred claim whose date has come is assigned again at once, like any new one (requirements v1.1, FR-06).
    if ((from === "info_requested" || from === "deferred") && to === "awaiting_approver") await assignClaim(db, claimId, now, getKeys());
    return;
  }
  if (to === "info_requested") return; // waiting for the student; the same approver gets the answer
  if (from === "flagged" && to === "awaiting_approver") return; // the approver opened a flagged claim to decide it (#49)
  if (from === "info_requested" && to === "awaiting_approver") {
    const emergency = (await db.query<{ emergency: boolean }>("SELECT v.emergency FROM claims c JOIN category_versions v ON v.id = c.category_version_id WHERE c.id = $1", [claimId])).rows[0]!.emergency;
    const dueAt = responseDue(emergency, now);
    const a = (await db.query<{ approver_person_id: string; ref: string }>(
      "UPDATE claim_assignments a SET due_at = $2 FROM claims c WHERE a.claim_id = $1 AND a.ended_at IS NULL AND c.id = a.claim_id RETURNING a.approver_person_id, c.ref", [claimId, dueAt])).rows[0]!;
    await notify(db, { personId: a.approver_person_id, template: "claim.info_answered", vars: { claim: a.ref, due: dueWords(dueAt) }, dedupeKey: `answered:${claimId}:${now.getTime()}` }, now);
    return;
  }
  // Anything else (approved, partly approved, rejected, sent for a second approval, bill checked...) is the approver's decision.
  await endAssignment(db, claimId, "decided", now);
}

export interface AssignmentReport { assigned: number; toSponsors: number; reminded: number; overdue: number; failed: number }

/**
 * Every few minutes: assigns what is waiting unassigned (oldest first), reminds approvers near the end of a response
 * time, and moves claims past it to another approver (alerting the sponsors). `claimIds` limits the pass to those claims.
 */
export async function runAssignment(pool: Pool, now = new Date(), keys: Keys = getKeys(), o: { claimIds?: string[] } = {}): Promise<AssignmentReport> {
  const report: AssignmentReport = { assigned: 0, toSponsors: 0, reminded: 0, overdue: 0, failed: 0 };
  const only = o.claimIds ?? null;
  const each = async (id: string, run: (db: Db) => Promise<void>) => {
    await withTransaction(pool, run).catch((e: unknown) => {
      console.error(`assignment failed for ${id}:`, e instanceof Error ? e.message : e);
      report.failed++;
    });
  };

  // 1. Past the response time: to an approver who has not had it, or the sponsors.
  const overdue = await pool.query<{ claim_id: string }>(
    `SELECT a.claim_id FROM claim_assignments a JOIN claims c ON c.id = a.claim_id
      WHERE a.ended_at IS NULL AND a.due_at <= $1 AND c.status = ANY($2) AND ($3::uuid[] IS NULL OR c.id = ANY($3)) ORDER BY a.due_at LIMIT 1000`,
    [now, ASSIGNABLE, only],
  );
  for (const { claim_id } of overdue.rows) {
    await each(claim_id, async (db) => {
      const c = (await getClaim(db, claim_id, { lock: true }))!;
      const late = await endAssignment(db, c.id, "response_time", now);
      if (!late) return;
      await db.query("INSERT INTO claim_events (claim_id, kind, actor_role, reason, occurred_at) VALUES ($1,'assignment','system',$2,$3)", [c.id, "the response time passed: reassigned", now]);
      const name = (await getFields(db, late, ["name"], keys).catch(() => ({ name: null }))).name ?? "The approver";
      await notifyRole(db, "sponsor", { template: "claim.response_time_passed", vars: { claim: c.ref, name }, dedupeKey: `assign.late:${c.id}:${now.getTime()}` }, now);
      const r = await assignClaim(db, c.id, now, keys, { exclude: await lateAssignees(db, c.id) });
      if (r.to === "sponsor") report.toSponsors++;
      report.overdue++;
    });
  }

  // 2. Waiting and unassigned: routed to an approver (decisions), or a bill to verify.
  const waiting = await pool.query<{ id: string }>(
    `SELECT c.id FROM claims c
      WHERE c.assigned_approver_id IS NULL AND c.status = ANY($1) AND ($2::uuid[] IS NULL OR c.id = ANY($2))
        AND (c.status IN ('bill_submitted', 'awaiting_second_approval', 'appealed') OR (SELECT route FROM claim_routing r WHERE r.claim_id = c.id ORDER BY r.id DESC LIMIT 1) = 'approver')
      ORDER BY c.submitted_at, c.ref LIMIT 1000`, [ASSIGNABLE, only],
  );
  for (const { id } of waiting.rows) {
    await each(id, async (db) => {
      const r = await assignClaim(db, id, now, keys, { exclude: await lateAssignees(db, id) });
      if (r.to === "approver") report.assigned++;
      else if (r.to === "sponsor") report.toSponsors++;
    });
  }

  // 3. Near the end of the response time: the approver is reminded, once per assignment.
  const near = await pool.query<{ id: string; claim_id: string; ref: string; approver_person_id: string; due_at: Date; emergency: boolean }>(
    `SELECT a.id, a.claim_id, c.ref, a.approver_person_id, a.due_at, v.emergency FROM claim_assignments a
       JOIN claims c ON c.id = a.claim_id JOIN category_versions v ON v.id = c.category_version_id
      WHERE a.ended_at IS NULL AND a.due_at > $1 AND a.due_at <= $1::timestamptz + interval '1 day' AND c.status = ANY($2) AND ($3::uuid[] IS NULL OR c.id = ANY($3))`,
    [now, ASSIGNABLE, only],
  );
  for (const a of near.rows) {
    if (a.due_at.getTime() - now.getTime() > (a.emergency ? NEAR_EMERGENCY_MS : NEAR_NORMAL_MS)) continue;
    await each(a.claim_id, async (db) => {
      if (await notify(db, { personId: a.approver_person_id, template: "claim.response_time_near", vars: { claim: a.ref, due: dueWords(a.due_at) }, dedupeKey: `assign.near:${a.id}` }, now)) report.reminded++;
    });
  }
  return report;
}

/** "6 Dec 2026, 5:00 PM" in India time. */
export const dueWords = (d: Date): string =>
  d.toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", hour12: true });

/** Daily: each active approver with something in their queue gets a summary (how many, how many due within a day). */
export async function sendDailySummaries(pool: Pool, now = new Date()): Promise<{ sent: number }> {
  return withTransaction(pool, async (db) => {
    const { rows } = await db.query<{ person_id: string; open: number; due_soon: number }>(
      `SELECT a.person_id, count(c.id)::int AS open,
              count(c.id) FILTER (WHERE x.due_at <= $1::timestamptz + interval '1 day')::int AS due_soon
         FROM approvers a JOIN claims c ON c.assigned_approver_id = a.person_id AND c.status = ANY($2)
         LEFT JOIN claim_assignments x ON x.claim_id = c.id AND x.ended_at IS NULL
        WHERE a.status = 'active' GROUP BY a.person_id`, [now, OPEN_QUEUE],
    );
    let sent = 0;
    const day = istDate(now);
    for (const r of rows) {
      if (await notify(db, { personId: r.person_id, template: "approver.daily_summary", vars: { open: String(r.open), soon: String(r.due_soon) }, dedupeKey: `approver.daily_summary:${r.person_id}:${day}` }, now)) sent++;
    }
    return { sent };
  });
}
