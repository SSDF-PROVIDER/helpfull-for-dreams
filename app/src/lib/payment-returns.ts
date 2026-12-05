import type { Pool } from "pg";
import { appendAudit } from "./audit";
import { payeeFor } from "./bank";
import { getClaim, transition } from "./claims";
import { getKeys } from "./crypto";
import type { Keys } from "./crypto";
import type { Db } from "./db-types";
import { reverse } from "./ledger";
import { notify } from "./notifications";
import { PaymentError, payeeOrThrow } from "./payments";
import type { RequestCtx } from "./request-context";
import { auditCtx } from "./request-context";
import { pastDateProblem } from "./time";
import { withTransaction } from "./tx";

/**
 * Returned payments (issue #65, plan v0 section 6 and S1 #6). The bank sends a payment back (closed account, wrong
 * IFSC), sometimes days after it was confirmed.
 *
 * - The payment becomes RETURNED (final; its UTR and the claim part are free again). Its ledger movements are
 *   reversed, so the money is set aside for the claim again: it never goes back to the pool.
 * - The claim goes to PAYMENT RETURNED (from paid, being confirmed, settled or awaiting a course's proof); its clocks
 *   stop (the bill clock of an advance, Phase 5). The student is told by SMS to check their bank details.
 * - It is READY TO PAY again by itself once the student's NEW bank details are verified and past their 48 hours
 *   (job `returned-payments-retry`), or when a sponsor has checked with the bank that the same account can be paid.
 */
export interface ReturnInput { paymentId: string; returnedBy: string | null; reason: string; returnedOn: string }

/** Marks a payment returned, in the caller's transaction (the statement import, #64, calls this for a credit line). */
export async function markReturned(db: Db, p: ReturnInput, ctx: RequestCtx = {}, now = new Date(), keys: Keys = getKeys()): Promise<{ claimId: string }> {
  const reason = p.reason?.trim() ?? "";
  const problems = [
    ...(reason.length < 3 || reason.length > 500 ? ["reason: what the bank said (3 to 500 characters)"] : []),
    ...[pastDateProblem("date returned", p.returnedOn, now)].filter((x): x is string => x !== null),
  ];
  if (problems.length > 0) throw new PaymentError("invalid", "The return has mistakes", { problems });
  const pay = (await db.query<{ id: string; ref: string; claim_id: string; status: string; paid_on: string }>(
    "SELECT id, ref, claim_id, status, to_char(paid_on, 'YYYY-MM-DD') AS paid_on FROM payments WHERE id = $1 FOR UPDATE", [p.paymentId],
  )).rows[0];
  if (!pay) throw new PaymentError("not_found", "Unknown payment");
  if (pay.status === "returned") throw new PaymentError("not_returnable", "This payment is already marked returned");
  if (p.returnedOn < pay.paid_on) throw new PaymentError("invalid", "The money cannot come back before it was paid", { problems: ["date returned: on or after the date paid"] });

  // Undo what the payment did in the ledger, newest first (confirmation, then the payment itself).
  const moves = await db.query<{ id: string }>(
    `SELECT t.id FROM ledger_transactions t
      WHERE t.ref = $1 AND t.kind IN ('payment.record', 'payment.confirm') AND t.reverses IS NULL
        AND NOT EXISTS (SELECT 1 FROM ledger_transactions r WHERE r.reverses = t.id)
      ORDER BY t.created_at DESC, t.kind = 'payment.record'`, [pay.ref],
  );
  for (const m of moves.rows) await reverse(db, { transactionId: m.id, kind: "payment.return", createdBy: p.returnedBy, memo: reason }, now);

  await db.query("UPDATE payments SET status = 'returned', returned_on = $2, returned_at = $3, returned_by = $4, return_reason = $5 WHERE id = $1", [pay.id, p.returnedOn, now, p.returnedBy, reason]);
  const actor = p.returnedBy ? { kind: "staff" as const, personId: p.returnedBy, role: "sponsor" as const } : { kind: "system" as const };
  const { claim } = await transition(db, { claimId: pay.claim_id, to: "payment_returned", actor, reason: `${pay.ref} returned by the bank: ${reason}` }, now, keys);
  await appendAudit(db, { actorPersonId: p.returnedBy, actorRole: p.returnedBy ? "sponsor" : "system", action: "payment.returned", entityType: "payment", entityId: pay.id, reason: `${pay.ref}: ${reason}`, ...auditCtx(ctx) }, keys);
  await notify(db, { personId: claim.studentPersonId, template: "payment.returned", vars: { claim: claim.ref }, dedupeKey: `payment.returned:${pay.id}` }, now);
  return { claimId: claim.id };
}

/** A sponsor records that the bank returned a payment. */
export const recordReturn = (pool: Pool, p: ReturnInput & { returnedBy: string }, ctx: RequestCtx = {}, now = new Date(), keys: Keys = getKeys()) =>
  withTransaction(pool, (db) => markReturned(db, p, ctx, now, keys));

/** The bank account version the claim's last returned payment went to. */
async function returnedTo(db: Db, claimId: string): Promise<string | null> {
  return (await db.query<{ v: string }>(
    "SELECT bank_account_version_id AS v FROM payments WHERE claim_id = $1 AND status = 'returned' ORDER BY returned_at DESC LIMIT 1", [claimId],
  )).rows[0]?.v ?? null;
}

/**
 * A sponsor has checked with the bank that the same account can be paid again (the money came back for a reason
 * that is now fixed): the claim is READY TO PAY again without new bank details.
 */
export async function retryReturned(pool: Pool, p: { claimId: string; sponsorPersonId: string; note: string }, now = new Date(), keys: Keys = getKeys()): Promise<void> {
  const note = p.note?.trim() ?? "";
  if (note.length < 3 || note.length > 500) throw new PaymentError("invalid", "Say what the bank confirmed (3 to 500 characters)");
  await withTransaction(pool, async (db) => {
    const c = await getClaim(db, p.claimId, { lock: true });
    if (!c || c.status !== "payment_returned") throw new PaymentError("not_returned", "This claim is not waiting after a returned payment");
    await payeeOrThrow(db, c.studentPersonId, now, keys);
    await transition(db, { claimId: c.id, to: "ready_to_pay", actor: { kind: "staff", personId: p.sponsorPersonId, role: "sponsor" }, reason: `pay again: ${note}` }, now, keys);
  });
}

/**
 * Job: a claim whose payment came back is READY TO PAY again once the student's new bank details (a different
 * version from the one that bounced) are verified and payable. One claim per transaction; a failure skips that claim.
 */
export async function retryReturnedPayments(pool: Pool, now = new Date(), keys: Keys = getKeys()): Promise<{ readyAgain: number; stillWaiting: number; failed: number }> {
  const out = { readyAgain: 0, stillWaiting: 0, failed: 0 };
  const { rows } = await pool.query<{ id: string }>("SELECT id FROM claims WHERE status = 'payment_returned' ORDER BY status_changed_at");
  for (const r of rows) {
    try {
      const moved = await withTransaction(pool, async (db) => {
        const c = await getClaim(db, r.id, { lock: true });
        if (!c || c.status !== "payment_returned") return false;
        const payee = await payeeFor(db, c.studentPersonId, now, keys);
        if (!payee.ok || payee.versionId === (await returnedTo(db, c.id))) return false;
        await transition(db, { claimId: c.id, to: "ready_to_pay", actor: { kind: "system" }, reason: "new bank details verified" }, now, keys);
        return true;
      });
      out[moved ? "readyAgain" : "stillWaiting"]++;
    } catch {
      out.failed++;
    }
  }
  return out;
}

export interface ReturnedItem { claimId: string; ref: string; studentPersonId: string; returnedOn: string; reason: string; paymentRef: string; newBankDetails: "none" | "being_checked" | "ready" }

/** Sponsors' list of claims whose payment came back, and whether the student has sent new bank details yet. */
export async function listReturned(db: Db, now = new Date(), keys: Keys = getKeys()): Promise<ReturnedItem[]> {
  const { rows } = await db.query<{ id: string; ref: string; student_person_id: string; returned_on: string; return_reason: string; pref: string; v: string }>(
    `SELECT c.id, c.ref, c.student_person_id, to_char(p.returned_on, 'YYYY-MM-DD') AS returned_on, p.return_reason, p.ref AS pref, p.bank_account_version_id AS v
       FROM claims c JOIN LATERAL (SELECT * FROM payments WHERE claim_id = c.id AND status = 'returned' ORDER BY returned_at DESC LIMIT 1) p ON true
      WHERE c.status = 'payment_returned' ORDER BY p.returned_at`,
  );
  const out: ReturnedItem[] = [];
  for (const r of rows) {
    const payee = await payeeFor(db, r.student_person_id, now, keys);
    const newBankDetails = payee.ok ? (payee.versionId === r.v ? "none" : "ready") : payee.reason === "change_in_progress" || payee.reason === "cooling_off" ? "being_checked" : "none";
    out.push({ claimId: r.id, ref: r.ref, studentPersonId: r.student_person_id, returnedOn: r.returned_on, reason: r.return_reason, paymentRef: r.pref, newBankDetails });
  }
  return out;
}
