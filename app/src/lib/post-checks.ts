import { createHash } from "node:crypto";
import type { Pool } from "pg";
import { eligibleApprovers, getApprover, touchApprover } from "./approvers";
import { appendAudit } from "./audit";
import { getCategoryVersion } from "./categories";
import { getClaim } from "./claims";
import type { Claim } from "./claims";
import type { ClaimStatus } from "./claim-status";
import { getKeys } from "./crypto";
import type { Keys } from "./crypto";
import type { Db } from "./db-types";
import { DomainError } from "./domain-error";
import { flagStudent } from "./fraud";
import { sourceBalances } from "./ledger";
import { rupeesText } from "./money";
import { notify, notifyRole } from "./notifications";
import { getFields } from "./personal-data";
import { openDeduction, recoveryEvent, stillStudying } from "./recovery";
import { withTransaction } from "./tx";

/**
 * The post-check of automatic approvals (issue #55, plan v0 section 5).
 *
 * When a claim is approved automatically, a share of them (the rule `post_check_sample_pct`, 5% by default) is chosen for a
 * person to check afterwards. The choice comes from the claim's id (a hash), so it is random across claims yet the same
 * every time it is worked out. The check goes round-robin to an approver who could have approved the claim (limit, no
 * conflict with the student, health-cleared for a health claim; the daily cap does not apply, as no money is approved).
 * When none can take it, it waits for the sponsors, who may also do it; the job hands it to an approver once one is free.
 *
 * The checker opens the claim on the review page (and its documents in the watermarked viewer) and gives a result:
 * - passed: recorded, nothing else changes;
 * - failed, with a note: the claim is FLAGGED (a flag approvers and sponsors see, with the note), the student is flagged so
 *   every later claim needs a person (routing, #39), and the sponsors are told to decide on recovery: none, a return by
 *   the student, or a deduction from their next payment (only while they are still a student). Recovery is decided once
 *   money was paid on the claim, up to what was paid.
 *
 * The claim's own status does not change: it may already be paid, and its bill or proof clocks run on as before. A
 * recovery moves the money in the ledger, so the unaccounted-money clocks (#73) never count it twice.
 */
export class PostCheckError extends DomainError {
  declare code: "not_found" | "invalid" | "already_checked" | "not_failed" | "already_decided" | "not_paid" | "too_much" | "has_left";
  constructor(code: PostCheckError["code"], message: string) {
    super(code, message, { not_found: 404, invalid: 400, already_checked: 409, not_failed: 409, already_decided: 409, not_paid: 409, too_much: 400, has_left: 409 }[code]);
  }
}

export type Recovery = "none" | "return" | "deduct";
export const RECOVERY_WORDS: Record<Recovery, string> = { none: "Nothing to recover", return: "The student returns it", deduct: "Deducted from the next payment" };

/** Whether a claim falls in the sample: a hash of its id, in hundredths of a percent, below the share. */
export function sampledForPostCheck(claimId: string, pct: number): boolean {
  if (pct <= 0) return false;
  if (pct >= 100) return true;
  return createHash("sha256").update(claimId).digest().readUInt32BE(0) % 10_000 < Math.round(pct * 100);
}

interface Row {
  id: string; claim_id: string; selected_at: Date; approver_person_id: string | null; assigned_at: Date | null;
  outcome: "passed" | "failed" | null; note: string | null; checked_by: string | null; checked_role: "approver" | "sponsor" | null; checked_at: Date | null;
  recovery: Recovery | null; recovery_paise: string | null; recovery_by: string | null; recovery_at: Date | null;
}
export interface PostCheck {
  id: string; claimId: string; selectedAt: Date; holder: string | null; assignedAt: Date | null;
  outcome: "passed" | "failed" | null; note: string | null; checkedBy: string | null; checkedRole: "approver" | "sponsor" | null; checkedAt: Date | null;
  recovery: Recovery | null; recoveryPaise: number | null; recoveryAt: Date | null;
}
const toCheck = (r: Row): PostCheck => ({
  id: r.id, claimId: r.claim_id, selectedAt: r.selected_at, holder: r.approver_person_id, assignedAt: r.assigned_at,
  outcome: r.outcome, note: r.note, checkedBy: r.checked_by, checkedRole: r.checked_role, checkedAt: r.checked_at,
  recovery: r.recovery, recoveryPaise: r.recovery_paise === null ? null : Number(r.recovery_paise), recoveryAt: r.recovery_at,
});

export async function postCheckOf(db: Db, claimId: string, o: { lock?: boolean } = {}): Promise<PostCheck | null> {
  const r = (await db.query<Row>(`SELECT * FROM post_checks WHERE claim_id = $1${o.lock ? " FOR UPDATE" : ""}`, [claimId])).rows[0];
  return r ? toCheck(r) : null;
}

const isActiveSponsor = async (db: Db, personId: string): Promise<boolean> =>
  (await db.query("SELECT 1 FROM users WHERE person_id = $1 AND role = 'sponsor' AND status = 'active'", [personId])).rows.length > 0;

/**
 * Who may do the claim's open post-check (review.ts `accessOf` asks this): the approver who holds it, or, while no
 * approver does, a sponsor. Null otherwise, and once it is checked.
 */
export async function postCheckRole(db: Db, claimId: string, who: { personId: string; roles: readonly string[] }): Promise<"approver" | "sponsor" | null> {
  const pc = await postCheckOf(db, claimId);
  if (!pc || pc.outcome !== null) return null;
  if (pc.holder !== null) return who.roles.includes("approver") && pc.holder === who.personId ? "approver" : null;
  return who.roles.includes("sponsor") && (await isActiveSponsor(db, who.personId)) ? "sponsor" : null;
}

/**
 * Chooses the claim for a post-check, in the caller's transaction (routing calls this right after an automatic approval,
 * when the claim falls in the sample), and gives it to an approver if one is free.
 */
export async function selectForPostCheck(db: Db, claimId: string, now: Date, keys: Keys = getKeys()): Promise<PostCheck> {
  const inserted = (await db.query<{ id: string }>(
    "INSERT INTO post_checks (claim_id, selected_at) VALUES ($1,$2) ON CONFLICT (claim_id) DO NOTHING RETURNING id", [claimId, now])).rows[0];
  if (inserted) {
    await db.query("INSERT INTO claim_events (claim_id, kind, actor_role, reason, occurred_at) VALUES ($1,'post_check','system',$2,$3)", [claimId, "chosen for a post-check of automatic approvals", now]);
    await appendAudit(db, { actorPersonId: null, actorRole: "system", action: "post_check.selected", entityType: "claim", entityId: claimId }, keys);
    await assignPostCheck(db, claimId, now, keys);
  }
  return (await postCheckOf(db, claimId))!;
}

/**
 * Gives an open, unheld post-check to an approver (round-robin, as claims are). When none can take it, the sponsors are
 * told, once; it stays theirs to do until an approver is free (the job tries again).
 */
export async function assignPostCheck(db: Db, claimId: string, now: Date, keys: Keys = getKeys()): Promise<string | null> {
  const pc = await postCheckOf(db, claimId, { lock: true });
  if (!pc || pc.outcome !== null || pc.holder !== null) return null;
  const c = (await getClaim(db, claimId))!;
  const category = (await getCategoryVersion(db, c.categoryVersionId))!;
  const amountPaise = c.amountApprovedPaise ?? c.amountRequestedPaise ?? 0;
  const eligible = await eligibleApprovers(db, { amountPaise, studentPersonId: c.studentPersonId, health: category.health }, now, { ignoreCap: true });
  if (eligible.length === 0) {
    await notifyRole(db, "sponsor", { template: "post_check.no_approver", vars: { claim: c.ref }, dedupeKey: `post_check.no_approver:${pc.id}` }, now);
    return null;
  }
  // A rotation of its own: the eligible approver given a post-check longest ago (never first). Claims' round-robin is left
  // alone, so checks never change whose turn it is for a claim.
  const next = (await db.query<{ person_id: string }>(
    `SELECT a.person_id FROM approvers a WHERE a.person_id = ANY($1)
      ORDER BY (SELECT max(p.assigned_at) FROM post_checks p WHERE p.approver_person_id = a.person_id) NULLS FIRST, a.created_at, a.person_id LIMIT 1`, [eligible])).rows[0]!.person_id;
  await db.query("UPDATE post_checks SET approver_person_id = $2, assigned_at = $3 WHERE id = $1", [pc.id, next, now]);
  const name = (await getFields(db, next, ["name"], keys).catch(() => ({ name: null }))).name ?? "an approver";
  await db.query("INSERT INTO claim_events (claim_id, kind, actor_role, reason, occurred_at) VALUES ($1,'post_check','system',$2,$3)", [c.id, `post-check given to ${name}`, now]);
  await notify(db, { personId: next, template: "post_check.assigned", vars: { claim: c.ref }, dedupeKey: `post_check.assigned:${pc.id}:${now.getTime()}` }, now);
  return next;
}

export interface PostCheckReport { assigned: number; released: number; failed: number }

/**
 * The job: an open post-check whose approver is no longer active (paused, left, signed out for good), or now has a
 * conflict with the student (or lost the health clearance a health claim needs), is taken back; every
 * open one nobody holds is offered to the approvers again.
 */
export async function runPostChecks(pool: Pool, now = new Date(), keys: Keys = getKeys()): Promise<PostCheckReport> {
  const report: PostCheckReport = { assigned: 0, released: 0, failed: 0 };
  const { rows } = await pool.query<{ claim_id: string; approver_person_id: string | null; active: boolean }>(
    `SELECT p.claim_id, p.approver_person_id,
            COALESCE(a.status = 'active' AND a.term_until > $1 AND EXISTS (SELECT 1 FROM users u WHERE u.person_id = a.person_id AND u.role = 'approver' AND u.status = 'active')
              AND NOT EXISTS (SELECT 1 FROM approver_conflicts x WHERE x.approver_person_id = a.person_id AND x.student_person_id = c.student_person_id AND x.removed_at IS NULL)
              AND (a.health_cleared OR NOT v.health), false) AS active
       FROM post_checks p JOIN claims c ON c.id = p.claim_id JOIN category_versions v ON v.id = c.category_version_id
       LEFT JOIN approvers a ON a.person_id = p.approver_person_id
      WHERE p.outcome IS NULL ORDER BY p.selected_at LIMIT 500`, [now]);
  for (const r of rows) {
    if (r.approver_person_id !== null && r.active) continue;
    try {
      await withTransaction(pool, async (db) => {
        if (r.approver_person_id !== null) {
          const done = await db.query("UPDATE post_checks SET approver_person_id = NULL, assigned_at = NULL WHERE claim_id = $1 AND outcome IS NULL AND approver_person_id = $2", [r.claim_id, r.approver_person_id]);
          if (done.rowCount) {
            report.released++;
            await db.query("INSERT INTO claim_events (claim_id, kind, actor_role, reason, occurred_at) VALUES ($1,'post_check','system',$2,$3)", [r.claim_id, "post-check taken back: its approver can no longer check it", now]);
          }
        }
        if (await assignPostCheck(db, r.claim_id, now, keys)) report.assigned++;
      });
    } catch (e) {
      report.failed++;
      console.error(`post-check failed for ${r.claim_id}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return report;
}

const textOf = (s: string | undefined, what: string): string => {
  const t = (s ?? "").trim();
  if (t.length < 3 || t.length > 1000) throw new PostCheckError("invalid", `Write ${what} (3 to 1000 characters)`);
  return t;
};

/**
 * The result of a post-check. A failure needs a note; it flags the claim and the student, and the sponsors are told to
 * decide on recovery.
 */
export async function recordPostCheck(
  pool: Pool, p: { claimId: string; personId: string; roles: readonly string[]; outcome: "passed" | "failed"; note?: string }, now = new Date(), keys: Keys = getKeys(),
): Promise<PostCheck> {
  if (p.outcome !== "passed" && p.outcome !== "failed") throw new PostCheckError("invalid", "outcome: passed or failed");
  const note = p.outcome === "failed" ? textOf(p.note, "what was wrong") : p.note?.trim() ? textOf(p.note, "a note") : null;
  return withTransaction(pool, async (db) => {
    const c = await getClaim(db, p.claimId, { lock: true });
    const pc = c ? await postCheckOf(db, c.id, { lock: true }) : null;
    if (!c || !pc) throw new PostCheckError("not_found", "This claim has no post-check for you");
    if (pc.outcome !== null) throw new PostCheckError("already_checked", "This claim was already checked");
    const role = await postCheckRole(db, c.id, p);
    if (!role) throw new PostCheckError("not_found", "This claim has no post-check for you");
    if (role === "approver") {
      const a = await getApprover(db, p.personId);
      if (a?.status !== "active") throw new PostCheckError("not_found", "This claim has no post-check for you");
    }
    await db.query("UPDATE post_checks SET outcome = $2, note = $3, checked_by = $4, checked_role = $5, checked_at = $6 WHERE id = $1", [pc.id, p.outcome, note, p.personId, role, now]);
    await db.query("INSERT INTO claim_events (claim_id, kind, actor_person_id, actor_role, reason, occurred_at) VALUES ($1,'post_check',$2,$3,$4,$5)",
      [c.id, p.personId, role, p.outcome === "passed" ? `post-check passed${note ? `: ${note}` : ""}` : `post-check FAILED: ${note}`, now]);
    if (p.outcome === "failed") {
      await db.query("INSERT INTO claim_flags (claim_id, kind, matched_claim_id, detail, created_at) VALUES ($1,'failed_post_check',NULL,$2,$3)", [c.id, `Failed its post-check: ${note}`, now]);
      await flagStudent(db, { personId: c.studentPersonId, reason: "failed_post_check", claimId: c.id }, now, keys);
      await notifyRole(db, "sponsor", { template: "post_check.failed", vars: { claim: c.ref }, dedupeKey: `post_check.failed:${pc.id}` }, now);
    }
    if (role === "approver") await touchApprover(db, p.personId, now);
    await appendAudit(db, { actorPersonId: p.personId, actorRole: role, action: `post_check.${p.outcome}`, entityType: "claim", entityId: c.id, subjectPersonId: c.studentPersonId, ...(note ? { reason: note } : {}) }, keys);
    return (await postCheckOf(db, c.id))!;
  });
}

/** What was paid on the claim and is still counted as paid to the student (what a recovery can be, at most). */
export const paidOn = async (db: Db, claimId: string): Promise<number> => Math.max(0, (await sourceBalances(db, "claim", claimId)).paid_to_students ?? 0);

/**
 * The sponsors' decision after a failed post-check: recover nothing, ask the student to return an amount, or deduct it from
 * their next payment (a student who has left can only return it). Up to what was paid on the claim; decided once.
 */
export async function decidePostCheckRecovery(
  pool: Pool, p: { claimId: string; sponsorPersonId: string; method: Recovery; amountPaise?: number }, now = new Date(), keys: Keys = getKeys(),
): Promise<PostCheck> {
  if (!(p.method in RECOVERY_WORDS)) throw new PostCheckError("invalid", "method: none, return or deduct");
  if (p.amountPaise !== undefined && (!Number.isSafeInteger(p.amountPaise) || p.amountPaise <= 0)) throw new PostCheckError("invalid", "Enter the amount to recover");
  return withTransaction(pool, async (db) => {
    const c = await getClaim(db, p.claimId, { lock: true });
    const pc = c ? await postCheckOf(db, c.id, { lock: true }) : null;
    if (!c || !pc) throw new PostCheckError("not_found", "Unknown post-check");
    if (pc.outcome !== "failed") throw new PostCheckError("not_failed", "Only a failed post-check needs a recovery decision");
    if (pc.recovery !== null) throw new PostCheckError("already_decided", "The recovery was already decided");
    const by = { personId: p.sponsorPersonId, role: "sponsor" as const };
    let amount: number | null = null;
    if (p.method !== "none") {
      const paid = await paidOn(db, c.id);
      if (paid <= 0) throw new PostCheckError("not_paid", "Nothing paid on this claim is left to recover: decide once it is paid, or choose to recover nothing");
      amount = p.amountPaise ?? paid;
      if (amount > paid) throw new PostCheckError("too_much", `At most Rs ${rupeesText(paid)} was paid on this claim`);
      const vars = { claim: c.ref, amount: rupeesText(amount) };
      if (p.method === "deduct") {
        if (!(await stillStudying(db, c.studentPersonId))) throw new PostCheckError("has_left", "The student is no longer paid by the fund: have it returned instead");
        await openDeduction(db, { claim: c, amountPaise: amount, reason: `failed post-check on ${c.ref}`, by: p.sponsorPersonId }, now);
        await notify(db, { personId: c.studentPersonId, template: "post_check.deducted", vars, dedupeKey: `post_check.deducted:${pc.id}` }, now);
        await recoveryEvent(db, c.id, by, `after the failed post-check, Rs ${vars.amount} to be deducted from the next payment`, now);
      } else {
        await notify(db, { personId: c.studentPersonId, template: "post_check.return_requested", vars, dedupeKey: `post_check.return:${pc.id}` }, now);
        await recoveryEvent(db, c.id, by, `after the failed post-check, the student was asked to return Rs ${vars.amount}`, now);
      }
    } else {
      await recoveryEvent(db, c.id, by, "after the failed post-check, nothing is recovered", now);
    }
    await db.query("UPDATE post_checks SET recovery = $2, recovery_paise = $3, recovery_by = $4, recovery_at = $5 WHERE id = $1", [pc.id, p.method, amount, p.sponsorPersonId, now]);
    await appendAudit(db, { actorPersonId: p.sponsorPersonId, actorRole: "sponsor", action: "post_check.recovery", entityType: "claim", entityId: c.id, subjectPersonId: c.studentPersonId, reason: amount === null ? p.method : `${p.method} Rs ${rupeesText(amount)}` }, keys);
    return (await postCheckOf(db, c.id))!;
  });
}

export interface PostCheckItem { claimId: string; ref: string; status: ClaimStatus; amountPaise: number | null; categoryName: string; health: boolean; selectedAt: Date; checkedAt: Date | null; note: string | null; paidPaise: number }

async function listOf(db: Db, where: string, params: unknown[], order: string): Promise<PostCheckItem[]> {
  const { rows } = await db.query<{ claim_id: string; ref: string; status: ClaimStatus; amount: string | null; name: string; health: boolean; selected_at: Date; checked_at: Date | null; note: string | null; paid: string | null }>(
    `SELECT p.claim_id, c.ref, c.status, COALESCE(c.amount_approved_paise, c.amount_requested_paise) AS amount, v.name, v.health, p.selected_at, p.checked_at, p.note,
            (SELECT sum(e.amount_paise) FROM ledger_entries e JOIN ledger_transactions t ON t.id = e.transaction_id
              WHERE t.source_type = 'claim' AND t.source_id = c.id::text AND e.account = 'paid_to_students') AS paid
       FROM post_checks p JOIN claims c ON c.id = p.claim_id JOIN category_versions v ON v.id = c.category_version_id
      WHERE ${where} ORDER BY ${order} LIMIT 200`, params);
  return rows.map((r) => ({ claimId: r.claim_id, ref: r.ref, status: r.status, amountPaise: r.amount === null ? null : Number(r.amount), categoryName: r.name, health: r.health, selectedAt: r.selected_at, checkedAt: r.checked_at, note: r.note, paidPaise: Math.max(0, Number(r.paid ?? 0)) }));
}

/** The open post-checks an approver holds, oldest first (their dashboard). */
export const approverPostChecks = (db: Db, personId: string) => listOf(db, "p.outcome IS NULL AND p.approver_person_id = $1", [personId], "p.selected_at, c.ref");

/** The sponsors' view: open post-checks no approver holds, and failed ones waiting for a recovery decision. */
export async function sponsorPostChecks(db: Db): Promise<{ toCheck: PostCheckItem[]; toDecide: PostCheckItem[] }> {
  return {
    toCheck: await listOf(db, "p.outcome IS NULL AND p.approver_person_id IS NULL", [], "p.selected_at, c.ref"),
    toDecide: await listOf(db, "p.outcome = 'failed' AND p.recovery IS NULL", [], "p.checked_at, c.ref"),
  };
}

/** For the review page: the claim's post-check, if it has one, and what was paid on it. */
export async function postCheckPanel(db: Db, c: Claim): Promise<(PostCheck & { paidPaise: number }) | null> {
  const pc = await postCheckOf(db, c.id);
  return pc ? { ...pc, paidPaise: await paidOn(db, c.id) } : null;
}
