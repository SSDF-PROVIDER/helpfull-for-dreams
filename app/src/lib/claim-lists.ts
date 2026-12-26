import type { Pool } from "pg";
import { getApprover } from "./approvers";
import { logView } from "./audit";
import { CLAIM_STATUSES, STATUS_LABELS } from "./claim-status";
import type { ClaimStatus } from "./claim-status";
import { getKeys } from "./crypto";
import type { Keys } from "./crypto";
import type { Db } from "./db-types";
import type { RequestCtx } from "./request-context";
import { withTransaction } from "./tx";

/**
 * Lists of claims beyond each person's work queue: every submitted claim for those who trace (sponsors and owners), and an
 * approver's own history (every claim they were given or decided). Opening one is read-only; deciding stays on the review page.
 */

/** What the student asked for, as they submitted it (details cannot change after submit). */
export interface ClaimRequest {
  purpose: string; billNumber: string; vendor: string; billDate: string | null; courseEndDate: string | null; emergencyKind: string | null;
  items: { description: string; amountPaise: number }[];
  /** Requirements v1.1 FR-05: what it costs in all and money from elsewhere, when the student gave them. */
  totalCostPaise?: number | null; otherFundingPaise?: number | null; otherFundingNote?: string;
}
export async function claimRequest(db: Db, claimId: string): Promise<ClaimRequest> {
  const d = (await db.query<{ purpose: string; bill_number: string; vendor: string; bill_date: string | null; course_end_date: string | null; emergency_kind: string | null; items: ClaimRequest["items"]; total_cost_paise: string | null; other_funding_paise: string | null; other_funding_note: string }>(
    "SELECT purpose, bill_number, vendor, to_char(bill_date, 'YYYY-MM-DD') AS bill_date, to_char(course_end_date, 'YYYY-MM-DD') AS course_end_date, emergency_kind, items, total_cost_paise, other_funding_paise, other_funding_note FROM claim_details WHERE claim_id = $1",
    [claimId])).rows[0];
  return { purpose: d?.purpose ?? "", billNumber: d?.bill_number ?? "", vendor: d?.vendor ?? "", billDate: d?.bill_date ?? null, courseEndDate: d?.course_end_date ?? null,
    emergencyKind: d?.emergency_kind ?? null, items: d?.items ?? [],
    totalCostPaise: d?.total_cost_paise == null ? null : Number(d.total_cost_paise), otherFundingPaise: d?.other_funding_paise == null ? null : Number(d.other_funding_paise), otherFundingNote: d?.other_funding_note ?? "" };
}

export interface ClaimRow { id: string; ref: string; status: ClaimStatus; claimType: string; categoryName: string; emergency: boolean; health: boolean; amountPaise: number | null; submittedAt: Date | null }
type Raw = { id: string; ref: string; status: ClaimStatus; claim_type: string; name: string; emergency: boolean; health: boolean; amount: string | null; submitted_at: Date | null };
const select = (extra = "") => `SELECT c.id, c.ref, c.status, c.claim_type, v.name, v.emergency, v.health, COALESCE(c.amount_approved_paise, c.amount_requested_paise) AS amount,
  c.submitted_at${extra} FROM claims c JOIN category_versions v ON v.id = c.category_version_id`;
const row = (r: Raw): ClaimRow => ({ id: r.id, ref: r.ref, status: r.status, claimType: r.claim_type, categoryName: r.name, emergency: r.emergency, health: r.health,
  amountPaise: r.amount === null ? null : Number(r.amount), submittedAt: r.submitted_at });

export const PAGE_SIZE = 50;
export const isStatus = (s: string | undefined): s is ClaimStatus => CLAIM_STATUSES.includes(s as ClaimStatus);

/** Every submitted claim (a draft is the student's own until they submit it), newest first, a page at a time; optionally one status. */
export async function allClaims(db: Db, o: { status?: ClaimStatus; page?: number } = {}): Promise<{ rows: ClaimRow[]; more: boolean }> {
  const page = Math.max(0, Math.floor(o.page ?? 0));
  const { rows } = await db.query<Raw>(
    `${select()} WHERE c.submitted_at IS NOT NULL AND ($1::text IS NULL OR c.status = $1)
      ORDER BY c.submitted_at DESC, c.ref DESC LIMIT $2 OFFSET $3`, [o.status ?? null, PAGE_SIZE + 1, page * PAGE_SIZE]);
  return { rows: rows.slice(0, PAGE_SIZE).map(row), more: rows.length > PAGE_SIZE };
}

/** The claims an approver handled: given to them at any time, or decided by them as an approver. */
const HANDLED = `(EXISTS (SELECT 1 FROM claim_assignments x WHERE x.claim_id = c.id AND x.approver_person_id = $1)
  OR EXISTS (SELECT 1 FROM claim_events e WHERE e.claim_id = c.id AND e.actor_person_id = $1 AND e.actor_role = 'approver'))`;

/** An approver's own history, newest first. A health claim only while they are health-cleared, as on the review page. */
export async function approverHistory(db: Db, personId: string): Promise<ClaimRow[]> {
  const healthCleared = (await getApprover(db, personId))?.healthCleared ?? false;
  const { rows } = await db.query<Raw>(
    `${select()} WHERE ${HANDLED} AND ($2 OR NOT v.health) ORDER BY c.submitted_at DESC NULLS LAST, c.ref DESC LIMIT 500`, [personId, healthCleared]);
  return rows.map(row);
}

export interface PastClaimView {
  claim: ClaimRow & { amountRequestedPaise: number | null; amountApprovedPaise: number | null };
  request: ClaimRequest;
  timeline: { at: Date; text: string; by: string; reason: string | null }[];
}

/**
 * One claim from an approver's history, read-only: what was asked and what happened to it. No student identity or contact
 * (the review page shows the name while the claim is theirs to decide). A claim they never handled is "not found"; the opening is logged.
 */
export async function approverPastClaim(pool: Pool, p: { personId: string; claimId: string }, ctx: RequestCtx = {}, keys: Keys = getKeys()): Promise<PastClaimView | null> {
  return withTransaction(pool, async (db) => {
    const healthCleared = (await getApprover(db, p.personId))?.healthCleared ?? false;
    const r = (await db.query<Raw & { amount_requested_paise: string | null; amount_approved_paise: string | null; student_person_id: string }>(
      `${select(", c.amount_requested_paise, c.amount_approved_paise, c.student_person_id")}
        WHERE c.id = $3 AND ${HANDLED} AND ($2 OR NOT v.health)`, [p.personId, healthCleared, p.claimId])).rows[0];
    if (!r) return null;
    const events = (await db.query<{ occurred_at: Date; from_status: ClaimStatus | null; to_status: ClaimStatus; actor_role: string; reason: string | null }>(
      "SELECT occurred_at, from_status, to_status, actor_role, reason FROM claim_events WHERE claim_id = $1 AND kind = 'status' ORDER BY id", [p.claimId])).rows;
    await logView(db, { actorPersonId: p.personId, actorRole: "approver", entityType: "student", entityId: r.student_person_id, subjectPersonId: r.student_person_id,
      ...(ctx.requestId ? { requestId: ctx.requestId } : {}), ...(ctx.ip ? { ip: ctx.ip } : {}) }, keys);
    const num = (x: string | null) => (x === null ? null : Number(x));
    return {
      claim: { ...row(r), amountRequestedPaise: num(r.amount_requested_paise), amountApprovedPaise: num(r.amount_approved_paise) },
      request: await claimRequest(db, p.claimId),
      timeline: events.map((e) => ({ at: e.occurred_at, text: `${e.from_status ? `${STATUS_LABELS[e.from_status]} → ` : ""}${STATUS_LABELS[e.to_status]}`, by: e.actor_role, reason: e.reason })),
    };
  });
}
