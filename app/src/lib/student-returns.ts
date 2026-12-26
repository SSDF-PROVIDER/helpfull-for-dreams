import type { Pool } from "pg";
import { appendAudit } from "./audit";
import { soleHolder } from "./two-person";
import { afterReturnConfirmed } from "./bill-checks";
import { closeIfReturned } from "./recovery";
import { getKeys } from "./crypto";
import type { Keys } from "./crypto";
import type { Db } from "./db-types";
import { DomainError } from "./domain-error";
import { processFundsQueue } from "./funds";
import { move, reverse, sourceBalances } from "./ledger";
import { TRANSFER_MODES, rupeesText } from "./money";
import type { TransferMode } from "./money";
import { notify, notifyRole } from "./notifications";
import { normaliseUtr, utrProblem } from "./payments";
import { uniqueViolation } from "./pg-errors";
import { nextReference } from "./references";
import { pastDateProblem } from "./time";
import { withTransaction } from "./tx";

/**
 * Student returns (issue #69, plan v0 section 6): a student pays money back into the trust account (spent less,
 * no longer needed, paid twice) by UPI or NEFT and enters the UTR. It is RET-..., UNCONFIRMED until a different person
 * confirms it, or a matching bank-statement credit does (#64), the same way as a donation.
 *
 * Ledger, on the claim: recording moves paid_to_students → returns_unconfirmed (no more than was paid for the claim);
 * confirming moves returns_unconfirmed → trust_bank, so the money is back in the pool and claims waiting for funds are
 * served; cancelling an unconfirmed return reverses the record. Recovery of unbilled advances is Phase 5.
 */
export const RETURN_STATUSES = ["unconfirmed", "confirmed", "cancelled"] as const;
export type ReturnStatus = (typeof RETURN_STATUSES)[number];

export class ReturnError extends DomainError {
  constructor(code: "invalid" | "not_found" | "nothing_paid" | "too_much" | "duplicate_utr" | "not_unconfirmed" | "same_person", message: string, extra: Record<string, unknown> = {}) {
    super(code, message, { invalid: 400, not_found: 404, nothing_paid: 409, too_much: 409, duplicate_utr: 409, not_unconfirmed: 409, same_person: 403 }[code], extra);
  }
}

export interface ReturnInput {
  studentPersonId: string; claimId: string; amountPaise: number; mode: TransferMode; utr: string;
  /** The date the student paid, YYYY-MM-DD (India). */
  paidOn: string;
  reason: string;
}

export function validateReturn(p: Omit<ReturnInput, "studentPersonId" | "claimId">, now = new Date()): string[] {
  const problems: string[] = [];
  if (!Number.isSafeInteger(p.amountPaise) || p.amountPaise <= 0) problems.push("amount: a positive amount in paise");
  if (!TRANSFER_MODES.includes(p.mode)) problems.push(`mode: one of ${TRANSFER_MODES.join(", ")}`);
  const utr = utrProblem(p.utr);
  if (utr) problems.push(utr);
  const date = pastDateProblem("date paid", p.paidOn, now);
  if (date) problems.push(date);
  const reason = p.reason?.trim() ?? "";
  if (reason.length < 3 || reason.length > 500) problems.push("reason: 3 to 500 characters");
  return problems;
}

/** The student records money they paid back for one of their claims. */
export async function recordStudentReturn(pool: Pool, p: ReturnInput, now = new Date(), keys: Keys = getKeys()): Promise<{ id: string; ref: string }> {
  const problems = validateReturn(p, now);
  if (problems.length > 0) throw new ReturnError("invalid", "The return has mistakes", { problems });
  const utr = normaliseUtr(p.utr);
  return withTransaction(pool, async (db) => {
    const claim = (await db.query<{ ref: string }>("SELECT ref FROM claims WHERE id = $1 AND student_person_id = $2 FOR UPDATE", [p.claimId, p.studentPersonId])).rows[0];
    if (!claim) throw new ReturnError("not_found", "Unknown claim");
    const paid = (await sourceBalances(db, "claim", p.claimId)).paid_to_students ?? 0;
    if (paid <= 0) throw new ReturnError("nothing_paid", "Nothing has been confirmed as paid for this claim yet");
    if (p.amountPaise > paid) throw new ReturnError("too_much", `At most Rs ${rupeesText(paid)} was paid for this claim`, { maxPaise: paid });
    const ref = await nextReference(db, "return", now);
    let id: string;
    try {
      id = (await db.query<{ id: string }>(
        `INSERT INTO student_returns (ref, student_person_id, claim_id, amount_paise, mode, utr, paid_on, reason, recorded_by, recorded_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$2,$9) RETURNING id`,
        [ref, p.studentPersonId, p.claimId, p.amountPaise, p.mode, utr, p.paidOn, p.reason.trim(), now],
      )).rows[0]!.id;
    } catch (e) {
      if (uniqueViolation(e) === "student_returns_utr") throw new ReturnError("duplicate_utr", "A return with this UTR is already recorded");
      throw e;
    }
    await move(db, { kind: "return.record", ref, sourceType: "claim", sourceId: p.claimId, createdBy: p.studentPersonId, from: "paid_to_students", to: "returns_unconfirmed", amountPaise: p.amountPaise, memo: `UTR ${utr}` }, now);
    await appendAudit(db, { actorPersonId: p.studentPersonId, actorRole: "student", action: "return.recorded", entityType: "student_return", entityId: id, reason: `${ref} for ${claim.ref}` }, keys);
    await notifyRole(db, "sponsor", { template: "return.to_confirm", vars: { ref, claim: claim.ref, amount: rupeesText(p.amountPaise) }, dedupeKey: `return.to_confirm:${id}` }, now);
    return { id, ref };
  });
}

interface ReturnRow { id: string; ref: string; student_person_id: string; claim_id: string; amount_paise: string; recorded_by: string; status: ReturnStatus }

async function lockUnconfirmed(db: Db, id: string): Promise<ReturnRow> {
  const r = (await db.query<ReturnRow>("SELECT id, ref, student_person_id, claim_id, amount_paise, recorded_by, status FROM student_returns WHERE id = $1 FOR UPDATE", [id])).rows[0];
  if (!r) throw new ReturnError("not_found", "Unknown return");
  if (r.status !== "unconfirmed") throw new ReturnError("not_unconfirmed", `This return is already ${r.status}`);
  return r;
}

async function markConfirmed(db: Db, r: ReturnRow, via: { by: string | null; statementLineId?: string }, now: Date, keys: Keys): Promise<void> {
  await db.query(
    "UPDATE student_returns SET status = 'confirmed', confirmed_via = $2, confirmed_by = $3, statement_line_id = $4, confirmed_at = $5 WHERE id = $1",
    [r.id, via.by ? "person" : "statement", via.by, via.statementLineId ?? null, now],
  );
  const amountPaise = Number(r.amount_paise);
  await move(db, { kind: "return.confirm", ref: r.ref, sourceType: "claim", sourceId: r.claim_id, createdBy: via.by, from: "returns_unconfirmed", to: "trust_bank", amountPaise }, now);
  await appendAudit(db, { actorPersonId: via.by, actorRole: via.by ? "sponsor" : "system", action: "return.confirmed", entityType: "student_return", entityId: r.id, reason: via.statementLineId ? `statement line ${via.statementLineId}` : r.ref }, keys);
  await afterReturnConfirmed(db, r.claim_id, now, keys); // a spent-less advance whose unused money is back is RETURNED (#72)
  await closeIfReturned(db, r.claim_id, now, keys); // so is an overdue bill or proof whose money is all back (#73)
  await notify(db, { personId: r.student_person_id, template: "return.confirmed", vars: { ref: r.ref, amount: rupeesText(amountPaise) }, dedupeKey: `return.confirmed:${r.id}` }, now);
}

/** A sponsor (not the person who recorded it, unless they are the only sponsor) confirms the money reached the fund's account. */
export async function confirmStudentReturn(pool: Pool, p: { id: string; confirmedBy: string }, now = new Date(), keys: Keys = getKeys()): Promise<void> {
  await withTransaction(pool, async (db) => {
    const r = await lockUnconfirmed(db, p.id);
    const alone = r.recorded_by === p.confirmedBy;
    if (alone && !(await soleHolder(db, p.confirmedBy, ["sponsor"]))) throw new ReturnError("same_person", "A different person must confirm a return you recorded");
    await markConfirmed(db, r, { by: p.confirmedBy }, now, keys);
    if (alone) await appendAudit(db, { actorPersonId: p.confirmedBy, actorRole: "sponsor", action: "return.confirmed_alone", entityType: "student_return", entityId: r.id, reason: "the only sponsor recorded and confirmed it" }, keys);
  });
  await processFundsQueue(pool, now, keys); // money back in the pool
}

/** For the bank statement import (#64): a matching credit line confirms the return. Runs in the caller's transaction. */
export async function confirmReturnFromStatement(db: Db, p: { id: string; statementLineId: string }, now = new Date(), keys: Keys = getKeys()): Promise<void> {
  await markConfirmed(db, await lockUnconfirmed(db, p.id), { by: null, statementLineId: p.statementLineId }, now, keys);
}

/**
 * An unconfirmed return recorded by mistake is cancelled: by the student who recorded it (`studentPersonId`), or by a
 * sponsor once the money never arrived. Its ledger record is reversed.
 */
export async function cancelStudentReturn(pool: Pool, p: { id: string; cancelledBy: string; reason: string; studentPersonId?: string }, now = new Date(), keys: Keys = getKeys()): Promise<void> {
  const reason = p.reason?.trim() ?? "";
  if (reason.length < 3 || reason.length > 500) throw new ReturnError("invalid", "Give a reason (3 to 500 characters)");
  await withTransaction(pool, async (db) => {
    const r = await lockUnconfirmed(db, p.id);
    if (p.studentPersonId && r.student_person_id !== p.studentPersonId) throw new ReturnError("not_found", "Unknown return");
    await db.query("UPDATE student_returns SET status = 'cancelled', cancelled_by = $2, cancelled_at = $3, cancel_reason = $4 WHERE id = $1", [r.id, p.cancelledBy, now, reason]);
    const recorded = (await db.query<{ id: string }>("SELECT id FROM ledger_transactions WHERE kind = 'return.record' AND ref = $1", [r.ref])).rows[0]!;
    await reverse(db, { transactionId: recorded.id, kind: "return.cancel", createdBy: p.cancelledBy, memo: reason }, now);
    await appendAudit(db, { actorPersonId: p.cancelledBy, actorRole: p.studentPersonId ? "student" : "sponsor", action: "return.cancelled", entityType: "student_return", entityId: r.id, reason }, keys);
  });
}

export interface StudentReturn {
  id: string; ref: string; claimId: string; claimRef: string; amountPaise: number; mode: TransferMode; utr: string; paidOn: string; reason: string;
  status: ReturnStatus; recordedAt: Date; confirmedVia: "person" | "statement" | null; confirmedAt: Date | null;
  /** For sponsors: true when the viewer may confirm it (unconfirmed, and they did not record it). */
  canConfirm: boolean;
}

/** One student's returns (`studentPersonId`), or every return for sponsors; newest first. */
export async function listStudentReturns(db: Db, viewer: string, opts: { studentPersonId?: string; status?: ReturnStatus; limit?: number } = {}): Promise<StudentReturn[]> {
  const { rows } = await db.query<{
    id: string; ref: string; claim_id: string; claim_ref: string; amount_paise: string; mode: TransferMode; utr: string; paid_on: string; reason: string;
    status: ReturnStatus; recorded_by: string; recorded_at: Date; confirmed_via: "person" | "statement" | null; confirmed_at: Date | null;
  }>(
    `SELECT r.id, r.ref, r.claim_id, c.ref AS claim_ref, r.amount_paise, r.mode, r.utr, to_char(r.paid_on, 'YYYY-MM-DD') AS paid_on, r.reason, r.status,
            r.recorded_by, r.recorded_at, r.confirmed_via, r.confirmed_at
       FROM student_returns r JOIN claims c ON c.id = r.claim_id
      WHERE ($1::uuid IS NULL OR r.student_person_id = $1) AND ($2::text IS NULL OR r.status = $2)
      ORDER BY r.recorded_at DESC, r.ref DESC LIMIT $3`,
    [opts.studentPersonId ?? null, opts.status ?? null, Math.min(opts.limit ?? 100, 500)],
  );
  const alone = !opts.studentPersonId && (await soleHolder(db, viewer, ["sponsor"]));
  return rows.map((r) => ({
    id: r.id, ref: r.ref, claimId: r.claim_id, claimRef: r.claim_ref, amountPaise: Number(r.amount_paise), mode: r.mode, utr: r.utr, paidOn: r.paid_on,
    reason: r.reason, status: r.status, recordedAt: r.recorded_at, confirmedVia: r.confirmed_via, confirmedAt: r.confirmed_at,
    canConfirm: !opts.studentPersonId && r.status === "unconfirmed" && (r.recorded_by !== viewer || alone),
  }));
}
