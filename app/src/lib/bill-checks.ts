import type { Pool } from "pg";
import { appendAudit } from "./audit";
import { clockEvent } from "./bills";
import { getClaim, transition } from "./claims";
import type { StaffRole } from "./claims";
import { getKeys } from "./crypto";
import type { Keys } from "./crypto";
import type { Db } from "./db-types";
import { DomainError } from "./domain-error";
import { rupeesText } from "./money";
import { notify } from "./notifications";
import { openDeduction } from "./recovery";
import { ruleSetVersion } from "./settings";
import { addIstDays, deadlineAfterDays, lastDayBefore } from "./time";
import { withTransaction } from "./tx";

/**
 * Bill verification and the one extension (issue #72, plan v0 section 7).
 *
 * An approver or sponsor compares a BILL SUBMITTED advance's bill with what was paid for it:
 * - match: BILL VERIFIED, then SETTLED;
 * - spent less: BILL VERIFIED until the unused amount comes back. A sponsor decides how: the student returns it
 *   (a student return, #69; once confirmed returns cover it the claim is RETURNED) or it is deducted from what the
 *   student is paid next (a student_deductions row; the claim is ADJUSTED; it is taken when money is set aside for the
 *   student's next claim, #73);
 * - spent more: BILL VERIFIED, then SETTLED; the student may file one reimbursement for the difference, linked to it;
 * - mismatch (wrong or unreadable bill): back to the student, BILL OVERDUE and blocked at once, until a bill that
 *   fits is uploaded.
 * One extension of at most `bill_extension_days` [7] is given by an approver or sponsor, with a reason, while the bill
 * is due or overdue. An overdue claim with an extension stays BILL OVERDUE but blocks nothing until the new date.
 */
export class BillCheckError extends DomainError {
  constructor(code: "invalid" | "not_found" | "not_submitted" | "not_spent_less" | "already_decided" | "not_due" | "already_extended", message: string) {
    super(code, message, { invalid: 400, not_found: 404, not_submitted: 409, not_spent_less: 409, already_decided: 409, not_due: 409, already_extended: 409 }[code]);
  }
}

export type BillOutcome = "match" | "spent_less" | "spent_more" | "mismatch";
type Checker = { personId: string; role: Extract<StaffRole, "approver" | "sponsor"> };

/**
 * What was paid for a claim and has not come back: confirmed payments, plus what was taken off them for money the
 * student owed (#73; the student had that too), less confirmed returns.
 */
export async function netPaid(db: Db, claimId: string): Promise<{ paidPaise: number; returnedPaise: number }> {
  const r = (await db.query<{ paid: string; returned: string }>(
    `SELECT (SELECT COALESCE(sum(amount_paise), 0) FROM payments WHERE claim_id = $1 AND status = 'confirmed')
          + (SELECT COALESCE(sum(amount_paise), 0) FROM deduction_takings WHERE claim_id = $1 AND undone_at IS NULL) AS paid,
            (SELECT COALESCE(sum(amount_paise), 0) FROM student_returns WHERE claim_id = $1 AND status = 'confirmed') AS returned`, [claimId],
  )).rows[0]!;
  return { paidPaise: Number(r.paid), returnedPaise: Number(r.returned) };
}

const reasonOf = (s: string | undefined, what: string) => {
  const t = s?.trim() ?? "";
  if (t.length < 3 || t.length > 500) throw new BillCheckError("invalid", `Say ${what} (3 to 500 characters)`);
  return t;
};

/**
 * The checker compares the bill with what was paid. Give the amount on the bill, or `mismatch` with what is wrong.
 * The outcome follows from the amounts; a mismatch sends it back to the student and blocks at once.
 */
export async function checkBill(
  pool: Pool, p: { claimId: string; checker: Checker; billPaise?: number; mismatch?: boolean; note?: string }, now = new Date(), keys: Keys = getKeys(),
): Promise<{ outcome: BillOutcome; differencePaise: number }> {
  if (p.mismatch) reasonOf(p.note, "what is wrong with the bill");
  else if (!Number.isSafeInteger(p.billPaise) || p.billPaise! <= 0) throw new BillCheckError("invalid", "Enter the amount on the bill");
  if (p.note !== undefined && p.note.trim().length > 500) throw new BillCheckError("invalid", "The note can be at most 500 characters");
  const actor = { kind: "staff" as const, personId: p.checker.personId, role: p.checker.role };
  return withTransaction(pool, async (db) => {
    const c = await getClaim(db, p.claimId, { lock: true });
    if (!c) throw new BillCheckError("not_found", "Unknown claim");
    if (c.claimType !== "advance" || c.status !== "bill_submitted") throw new BillCheckError("not_submitted", "This claim has no bill waiting to be checked");
    // A bill assigned to an approver (#48) is theirs to check; a sponsor may check any.
    if (p.checker.role === "approver" && (await db.query("SELECT 1 FROM claims WHERE id = $1 AND assigned_approver_id IS NOT NULL AND assigned_approver_id <> $2", [c.id, p.checker.personId])).rows.length > 0) {
      throw new BillCheckError("not_found", "This bill is in another approver's queue");
    }
    const { paidPaise } = await netPaid(db, c.id);
    const bill = p.mismatch ? null : p.billPaise!;
    const outcome: BillOutcome = bill === null ? "mismatch" : bill === paidPaise ? "match" : bill < paidPaise ? "spent_less" : "spent_more";
    const differencePaise = bill === null ? 0 : Math.abs(bill - paidPaise);
    const note = p.note?.trim() || null;
    await db.query(
      "INSERT INTO bill_checks (claim_id, outcome, paid_paise, bill_paise, note, checked_by, checker_role, checked_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
      [c.id, outcome, paidPaise, bill, note, p.checker.personId, p.checker.role, now],
    );
    const vars = { claim: c.ref, amount: rupeesText(differencePaise) };
    if (outcome === "mismatch") {
      // Re-blocked at once: the deadline is now (or already past), whatever extension was given.
      await transition(db, { claimId: c.id, to: "bill_overdue", actor, reason: `bill does not match: ${note}` }, now, keys);
      await db.query("UPDATE claims SET bill_due_at = LEAST(COALESCE(bill_due_at, $2), $2) WHERE id = $1", [c.id, now]);
      await notify(db, { personId: c.studentPersonId, template: "bill.mismatch", vars: { claim: c.ref, reason: note!.slice(0, 120) }, dedupeKey: `bill.mismatch:${c.id}:${now.getTime()}` }, now);
      await notify(db, { personId: c.studentPersonId, template: "claims.blocked", vars: { claim: c.ref }, dedupeKey: `bill.blocked:${c.id}:${now.getTime()}` }, now);
    } else {
      await transition(db, { claimId: c.id, to: "bill_verified", actor, reason: outcome === "match" ? "bill matches the amount paid" : `bill is Rs ${rupeesText(differencePaise)} ${outcome === "spent_less" ? "less" : "more"} than paid` }, now, keys);
      if (outcome !== "spent_less") await transition(db, { claimId: c.id, to: "settled", actor: { kind: "system" }, reason: "bill verified" }, now, keys);
      const template = outcome === "match" ? "bill.verified" : outcome === "spent_less" ? "bill.spent_less" : "bill.spent_more";
      await notify(db, { personId: c.studentPersonId, template, vars, dedupeKey: `bill.checked:${c.id}:${now.getTime()}` }, now);
    }
    await appendAudit(db, { actorPersonId: p.checker.personId, actorRole: p.checker.role, action: "bill.checked", entityType: "claim", entityId: c.id, reason: `${outcome}${bill === null ? "" : ` bill ${bill} paid ${paidPaise}`}${note ? `: ${note}` : ""}` }, keys);
    return { outcome, differencePaise };
  });
}

async function latestCheck(db: Db, claimId: string) {
  return (await db.query<{ id: string; outcome: BillOutcome; paid_paise: string; bill_paise: string | null; recovery: string | null }>(
    "SELECT id, outcome, paid_paise, bill_paise, recovery FROM bill_checks WHERE claim_id = $1 ORDER BY checked_at DESC, id DESC LIMIT 1", [claimId],
  )).rows[0] ?? null;
}

/** What is still unused on a spent-less claim: paid, less the bill, less what the student has returned (confirmed). */
async function unusedLeft(db: Db, claimId: string, check: { paid_paise: string; bill_paise: string | null }): Promise<number> {
  const { returnedPaise } = await netPaid(db, claimId);
  return Math.max(0, Number(check.paid_paise) - Number(check.bill_paise) - returnedPaise);
}

/** True when the latest bill check found less spent than paid and a sponsor asked the student to return the rest. */
export async function returnAsked(db: Db, claimId: string): Promise<boolean> {
  const check = await latestCheck(db, claimId);
  return check?.outcome === "spent_less" && check.recovery === "return";
}

/** Spent-less claims whose unused money has no recovery decided yet, for the sponsors' "money to recover" screen. */
export async function spentLessToDecide(db: Db): Promise<{ claimId: string; ref: string; paidPaise: number; billPaise: number; unusedPaise: number; checkedAt: Date }[]> {
  const rows = (await db.query<{ claim_id: string; ref: string; paid_paise: string; bill_paise: string | null; checked_at: Date; outcome: BillOutcome; recovery: string | null }>(
    `SELECT DISTINCT ON (b.claim_id) b.claim_id, c.ref, b.paid_paise, b.bill_paise, b.checked_at, b.outcome, b.recovery
       FROM bill_checks b JOIN claims c ON c.id = b.claim_id
      WHERE c.status = 'bill_verified'
      ORDER BY b.claim_id, b.checked_at DESC, b.id DESC`,
  )).rows.filter((r) => r.outcome === "spent_less" && r.recovery === null); // the latest check of each claim decides
  const out = [];
  for (const r of rows) out.push({ claimId: r.claim_id, ref: r.ref, paidPaise: Number(r.paid_paise), billPaise: Number(r.bill_paise), unusedPaise: await unusedLeft(db, r.claim_id, r), checkedAt: r.checked_at });
  return out.sort((a, b) => a.checkedAt.getTime() - b.checkedAt.getTime());
}

/**
 * A sponsor decides how a spent-less claim's unused amount comes back: the student returns it, or it is deducted from
 * what they are paid next (the claim is then ADJUSTED and the student owes it as a deduction).
 */
export async function decideRecovery(pool: Pool, p: { claimId: string; sponsorPersonId: string; method: "return" | "deduct" }, now = new Date(), keys: Keys = getKeys()): Promise<{ amountPaise: number }> {
  if (p.method !== "return" && p.method !== "deduct") throw new BillCheckError("invalid", "method: return or deduct");
  return withTransaction(pool, async (db) => {
    const c = await getClaim(db, p.claimId, { lock: true });
    if (!c) throw new BillCheckError("not_found", "Unknown claim");
    const check = await latestCheck(db, c.id);
    if (c.status !== "bill_verified" || check?.outcome !== "spent_less") throw new BillCheckError("not_spent_less", "Only a verified bill that was less than the amount paid has money to come back");
    if (check.recovery) throw new BillCheckError("already_decided", `It was already decided: ${check.recovery}`);
    const amountPaise = await unusedLeft(db, c.id, check);
    await db.query("UPDATE bill_checks SET recovery = $2, recovery_decided_by = $3, recovery_decided_at = $4 WHERE id = $1", [check.id, p.method, p.sponsorPersonId, now]);
    const actor = { kind: "staff" as const, personId: p.sponsorPersonId, role: "sponsor" as const };
    if (p.method === "deduct") {
      await openDeduction(db, { claim: c, amountPaise, reason: `unused on ${c.ref} (bill less than paid)`, by: p.sponsorPersonId }, now);
      await transition(db, { claimId: c.id, to: "adjusted", actor, reason: `Rs ${rupeesText(amountPaise)} to be deducted from the next payment` }, now, keys);
      await notify(db, { personId: c.studentPersonId, template: "bill.deducted", vars: { claim: c.ref, amount: rupeesText(amountPaise) }, dedupeKey: `bill.recovery:${c.id}` }, now);
    } else {
      await notify(db, { personId: c.studentPersonId, template: "bill.return_requested", vars: { claim: c.ref, amount: rupeesText(amountPaise) }, dedupeKey: `bill.recovery:${c.id}` }, now);
      if (amountPaise === 0) await transition(db, { claimId: c.id, to: "returned", actor, reason: "already returned" }, now, keys);
    }
    await appendAudit(db, { actorPersonId: p.sponsorPersonId, actorRole: "sponsor", action: "bill.recovery_decided", entityType: "claim", entityId: c.id, reason: `${p.method} Rs ${rupeesText(amountPaise)}` }, keys);
    return { amountPaise };
  });
}

/** After a student return is confirmed (same transaction): a spent-less claim whose unused amount is now back is RETURNED. */
export async function afterReturnConfirmed(db: Db, claimId: string, now: Date, keys: Keys): Promise<void> {
  const c = await getClaim(db, claimId, { lock: true });
  if (c?.status !== "bill_verified") return;
  const check = await latestCheck(db, c.id);
  if (check?.outcome !== "spent_less" || check.recovery === "deduct") return;
  if ((await unusedLeft(db, c.id, check)) === 0) await transition(db, { claimId: c.id, to: "returned", actor: { kind: "system" }, reason: "the unused amount was returned" }, now, keys);
}

/**
 * The one extension: the bill is due `bill_extension_days` later (from the deadline, or from today if it has passed).
 * Given while the bill is due or overdue, with a reason; an extended overdue claim blocks nothing until the new date.
 */
export async function extendBill(pool: Pool, p: { claimId: string; by: Checker; reason: string }, now = new Date(), keys: Keys = getKeys()): Promise<{ dueAt: Date }> {
  const reason = reasonOf(p.reason, "why the extension is given");
  return withTransaction(pool, async (db) => {
    const c = await getClaim(db, p.claimId, { lock: true });
    if (!c) throw new BillCheckError("not_found", "Unknown claim");
    const r = (await db.query<{ bill_due_at: Date | null; bill_extended_at: Date | null }>("SELECT bill_due_at, bill_extended_at FROM claims WHERE id = $1", [c.id])).rows[0]!;
    if (c.claimType !== "advance" || !["paid", "bill_overdue"].includes(c.status) || !r.bill_due_at) throw new BillCheckError("not_due", "Only an advance whose bill is due or overdue can be given more time");
    if (r.bill_extended_at) throw new BillCheckError("already_extended", "This bill was already given its one extension");
    const days = (await ruleSetVersion(db, c.ruleVersion))!.values.bill_extension_days;
    const dueAt = r.bill_due_at > now ? addIstDays(r.bill_due_at, days) : deadlineAfterDays(now, days);
    await db.query("UPDATE claims SET bill_due_at = $2, bill_extended_at = $3, bill_extended_by = $4, bill_extension_reason = $5 WHERE id = $1", [c.id, dueAt, now, p.by.personId, reason]);
    await clockEvent(db, c.id, `extended by ${days} days: ${reason}; bill now due by the end of ${lastDayBefore(dueAt)}`, now, keys);
    await appendAudit(db, { actorPersonId: p.by.personId, actorRole: p.by.role, action: "bill.extended", entityType: "claim", entityId: c.id, reason }, keys);
    await notify(db, { personId: c.studentPersonId, template: "bill.extended", vars: { claim: c.ref, date: lastDayBefore(dueAt) }, dedupeKey: `bill.extended:${c.id}` }, now);
    return { dueAt };
  });
}

/** For the reimbursement of an overspent advance: the advance must be the student's, settled after a spent-more check. */
export async function overspentAdvance(db: Db, studentPersonId: string, advanceId: string): Promise<{ categoryVersionId: string; excessPaise: number; ref: string } | null> {
  const r = (await db.query<{ ref: string; category_version_id: string; paid_paise: string; bill_paise: string }>(
    `SELECT c.ref, c.category_version_id, b.paid_paise, b.bill_paise FROM claims c
       JOIN LATERAL (SELECT * FROM bill_checks WHERE claim_id = c.id ORDER BY checked_at DESC, id DESC LIMIT 1) b ON true
      WHERE c.id = $1 AND c.student_person_id = $2 AND c.claim_type = 'advance' AND b.outcome = 'spent_more'`, [advanceId, studentPersonId],
  )).rows[0];
  return r ? { categoryVersionId: r.category_version_id, excessPaise: Number(r.bill_paise) - Number(r.paid_paise), ref: r.ref } : null;
}
