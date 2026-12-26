import type { Pool } from "pg";
import { appendAudit } from "./audit";
import { CATEGORY_LIMITS, getCategoryVersion } from "./categories";
import type { Keys } from "./crypto";
import { getKeys } from "./crypto";
import type { Db } from "./db-types";
import { DomainError } from "./domain-error";
import { formatRupees } from "./money";
import { notify } from "./notifications";
import { assertSecondPerson } from "./two-person";
import { withTransaction } from "./tx";

/**
 * Possible later support (requirements v1.1, FR-09): "after the learning review, up to Rs 20,000 more may be given".
 * It is recorded on a claim the fund approved, and it is NOT a promise: no money is set aside and the pool does not
 * count it. A sponsor approves it later (a different sponsor from the one who proposed it, unless there is only one).
 * Even then the student sends a claim for it, which is decided and set aside like any other: approved later support
 * only lets that claim name it, so the decider sees it was agreed beforehand. Never for a health category.
 */
export const LATER_SUPPORT = { conditionMin: 3, conditionMax: 500, noteMax: 500 } as const;
export type LaterSupportStatus = "proposed" | "approved" | "declined" | "withdrawn";

export class LaterSupportError extends DomainError {
  constructor(code: "invalid" | "not_found" | "not_allowed" | "same_person" | "used", message: string) {
    super(code, message, code === "not_found" ? 404 : code === "invalid" ? 400 : 409);
  }
}

/** Statuses a claim has once the fund approved it (in full or in part); later support is proposed on one of these. */
export const AFTER_APPROVAL: readonly string[] = ["approved", "auto_approved", "waiting_for_funds", "ready_to_pay", "paid_unconfirmed", "paid", "payment_returned",
  "bill_overdue", "bill_submitted", "bill_verified", "awaiting_completion_proof", "proof_submitted", "proof_overdue", "settled"];
/** A claim that still stands (not refused, cancelled or expired): one per approved later support. */
const LIVE = "c.status NOT IN ('rejected', 'cancelled', 'expired')";

export interface LaterSupport {
  id: string; claimId: string; claimRef: string; studentPersonId: string; categoryId: string; categoryName: string;
  amountPaise: number; condition: string; status: LaterSupportStatus; proposedBy: string; proposedAt: Date;
  decidedBy: string | null; decidedAt: Date | null; decisionNote: string | null;
  /** The live claim the student sent for it, if any. */
  usedBy: { claimId: string; ref: string } | null;
}

const SELECT = `SELECT l.*, c.ref AS claim_ref, cat.name AS category_name,
    (SELECT json_build_object('claimId', u.id, 'ref', u.ref) FROM claims u WHERE u.later_support_id = l.id AND ${LIVE.replaceAll("c.", "u.")} LIMIT 1) AS used_by
  FROM later_support l JOIN claims c ON c.id = l.claim_id
  JOIN LATERAL (SELECT name FROM category_versions WHERE category_id = l.category_id ORDER BY version DESC LIMIT 1) cat ON true`;
interface Row {
  id: string; claim_id: string; claim_ref: string; student_person_id: string; category_id: string; category_name: string; amount_paise: string; condition: string;
  status: LaterSupportStatus; proposed_by: string; proposed_at: Date; decided_by: string | null; decided_at: Date | null; decision_note: string | null; used_by: { claimId: string; ref: string } | null;
}
const toItem = (r: Row): LaterSupport => ({
  id: r.id, claimId: r.claim_id, claimRef: r.claim_ref, studentPersonId: r.student_person_id, categoryId: r.category_id, categoryName: r.category_name,
  amountPaise: Number(r.amount_paise), condition: r.condition, status: r.status, proposedBy: r.proposed_by, proposedAt: r.proposed_at,
  decidedBy: r.decided_by, decidedAt: r.decided_at, decisionNote: r.decision_note, usedBy: r.used_by,
});

export const laterSupportForClaim = async (db: Db, claimId: string): Promise<LaterSupport[]> =>
  (await db.query<Row>(`${SELECT} WHERE l.claim_id = $1 ORDER BY l.proposed_at`, [claimId])).rows.map(toItem);
export const laterSupportForStudent = async (db: Db, studentPersonId: string): Promise<LaterSupport[]> =>
  (await db.query<Row>(`${SELECT} WHERE l.student_person_id = $1 ORDER BY l.proposed_at DESC`, [studentPersonId])).rows.map(toItem);
/** Everything still proposed (waiting for a sponsor), oldest first. */
export const laterSupportToDecide = async (db: Db): Promise<LaterSupport[]> =>
  (await db.query<Row>(`${SELECT} WHERE l.status = 'proposed' ORDER BY l.proposed_at`)).rows.map(toItem);

/** For the Money page: possible later support, which is not counted in the pool (it is not set aside). */
export async function laterSupportTotals(db: Db): Promise<{ proposedPaise: number; approvedUnclaimedPaise: number }> {
  const r = (await db.query<{ proposed: string | null; approved: string | null }>(
    `SELECT sum(amount_paise) FILTER (WHERE status = 'proposed') AS proposed,
            sum(amount_paise) FILTER (WHERE status = 'approved' AND NOT EXISTS (SELECT 1 FROM claims c WHERE c.later_support_id = l.id AND ${LIVE})) AS approved
       FROM later_support l`)).rows[0]!;
  return { proposedPaise: Number(r.proposed ?? 0), approvedUnclaimedPaise: Number(r.approved ?? 0) };
}

/** A sponsor records possible later support on a claim the fund approved. The student is told it is not a promise. */
export async function proposeLaterSupport(
  pool: Pool, p: { claimId: string; amountPaise: number; condition: string; proposedBy: string }, now = new Date(), keys: Keys = getKeys(),
): Promise<string> {
  const condition = p.condition.trim();
  if (condition.length < LATER_SUPPORT.conditionMin || condition.length > LATER_SUPPORT.conditionMax) throw new LaterSupportError("invalid", `Say what it depends on (${LATER_SUPPORT.conditionMin} to ${LATER_SUPPORT.conditionMax} characters)`);
  if (!Number.isSafeInteger(p.amountPaise) || p.amountPaise <= 0 || p.amountPaise > CATEGORY_LIMITS.maxPaiseCeiling) throw new LaterSupportError("invalid", `The amount must be more than zero and at most ${formatRupees(CATEGORY_LIMITS.maxPaiseCeiling)}`);
  return withTransaction(pool, async (db) => {
    const c = (await db.query<{ ref: string; status: string; student_person_id: string; category_version_id: string }>(
      "SELECT ref, status, student_person_id, category_version_id FROM claims WHERE id = $1 FOR UPDATE", [p.claimId])).rows[0];
    if (!c) throw new LaterSupportError("not_found", "Unknown claim");
    const category = (await getCategoryVersion(db, c.category_version_id))!;
    if (category.health) throw new LaterSupportError("not_allowed", "Medical help never depends on a learning review, so it has no later support");
    if (!AFTER_APPROVAL.includes(c.status)) throw new LaterSupportError("not_allowed", "Later support is noted on a claim the fund has approved");
    const id = (await db.query<{ id: string }>(
      "INSERT INTO later_support (claim_id, student_person_id, category_id, amount_paise, condition, proposed_by, proposed_at) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id",
      [p.claimId, c.student_person_id, category.categoryId, p.amountPaise, condition, p.proposedBy, now])).rows[0]!.id;
    await appendAudit(db, { actorPersonId: p.proposedBy, actorRole: "sponsor", action: "later_support.proposed", entityType: "claim", entityId: p.claimId, reason: `${c.ref}: up to ${formatRupees(p.amountPaise)} if ${condition}` }, keys);
    await notify(db, { personId: c.student_person_id, template: "later_support.proposed", vars: { claim: c.ref, amount: formatRupees(p.amountPaise), condition: condition.slice(0, 120) }, dedupeKey: `later_support.proposed:${id}` }, now);
    return id;
  });
}

/**
 * A sponsor decides proposed later support: approve it (a different sponsor from the proposer, unless they are the only
 * one), decline it with a reason, or the proposer withdraws it. Decided once.
 */
export async function decideLaterSupport(
  pool: Pool, p: { id: string; decidedBy: string; decision: "approve" | "decline" | "withdraw"; note?: string }, now = new Date(), keys: Keys = getKeys(),
): Promise<void> {
  const note = p.note?.trim() || null;
  if (note && note.length > LATER_SUPPORT.noteMax) throw new LaterSupportError("invalid", `The note can be at most ${LATER_SUPPORT.noteMax} characters`);
  if (p.decision === "decline" && (!note || note.length < 3)) throw new LaterSupportError("invalid", "Say why it is declined (the student reads it)");
  await withTransaction(pool, async (db) => {
    const r = (await db.query<Row>(`${SELECT} WHERE l.id = $1 FOR UPDATE OF l`, [p.id])).rows[0];
    if (!r) throw new LaterSupportError("not_found", "Unknown later support");
    if (r.status !== "proposed") throw new LaterSupportError("not_allowed", `It is already ${r.status}`);
    if (p.decision === "withdraw" && r.proposed_by !== p.decidedBy) throw new LaterSupportError("not_allowed", "Only the sponsor who proposed it can withdraw it");
    if (p.decision === "approve") {
      try {
        await assertSecondPerson(db, r.proposed_by, p.decidedBy, ["sponsor"]);
      } catch {
        throw new LaterSupportError("same_person", "A different sponsor approves later support you proposed. If you are the only sponsor, you may approve it yourself.");
      }
    }
    const status: LaterSupportStatus = p.decision === "approve" ? "approved" : p.decision === "decline" ? "declined" : "withdrawn";
    await db.query("UPDATE later_support SET status = $2, decided_by = $3, decided_at = $4, decision_note = $5 WHERE id = $1", [p.id, status, p.decidedBy, now, note]);
    const alone = p.decision === "approve" && r.proposed_by === p.decidedBy;
    await appendAudit(db, { actorPersonId: p.decidedBy, actorRole: "sponsor", action: `later_support.${status}${alone ? "_alone" : ""}`, entityType: "claim", entityId: r.claim_id, reason: `${r.claim_ref}: ${formatRupees(Number(r.amount_paise))}${note ? `: ${note}` : ""}` }, keys);
    if (status !== "withdrawn") {
      await notify(db, { personId: r.student_person_id, template: status === "approved" ? "later_support.approved" : "later_support.declined",
        vars: { claim: r.claim_ref, amount: formatRupees(Number(r.amount_paise)), category: r.category_name, reason: (note ?? "").slice(0, 120) }, dedupeKey: `later_support.${status}:${p.id}` }, now);
    }
  });
}

/**
 * A student starts a claim for approved later support: it must be theirs, approved, in this category, and not already
 * used by a claim that still stands. Call holding the student's claim lock. Returns the amount agreed.
 */
export async function laterSupportForNewClaim(db: Db, p: { laterSupportId: string; studentPersonId: string; categoryId: string }): Promise<number> {
  const r = (await db.query<Row>(`${SELECT} WHERE l.id = $1 FOR UPDATE OF l`, [p.laterSupportId])).rows[0];
  if (!r || r.student_person_id !== p.studentPersonId) throw new LaterSupportError("not_found", "Unknown later support");
  if (r.status !== "approved") throw new LaterSupportError("not_allowed", "This later support is not approved, so there is nothing to claim yet");
  if (r.category_id !== p.categoryId) throw new LaterSupportError("not_allowed", `Claim it in ${r.category_name}`);
  if (r.used_by) throw new LaterSupportError("used", `It is already claimed with ${r.used_by.ref}`);
  return Number(r.amount_paise);
}
