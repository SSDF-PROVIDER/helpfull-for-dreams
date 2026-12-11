import { APPROVING_STATUSES } from "./claim-status";
import type { Pool } from "pg";
import { appendAudit } from "./audit";
import { getClaim, transition } from "./claims";
import type { Claim, StaffRole } from "./claims";
import { getKeys } from "./crypto";
import type { Keys } from "./crypto";
import type { Db } from "./db-types";
import { DomainError } from "./domain-error";
import { flagStudent } from "./fraud";
import { move, sourceBalances } from "./ledger";
import { rupeesText } from "./money";
import { notify, notifyRole } from "./notifications";
import { nextReference } from "./references";
import { addIstDays } from "./time";
import { withTransaction } from "./tx";
import { approveAndExecute, requestAction } from "./two-person";
import type { PendingAction } from "./two-person";

/**
 * Money paid but never accounted for (issue #73, plan v0 section 7).
 *
 * An advance whose bill is overdue (and not under an extension), or a course whose completion proof is overdue (#74),
 * holds money that was paid and not accounted for: what the ledger still has as paid to the student for that claim.
 * - Day 30 (day 0 is the confirmed payment; a course's day 0 is 15 days before its proof was due, so the due date is
 *   day 15 as for a bill): whoever approved the claim is asked to message the student. The approver's message goes to
 *   the student in the app, and what came of it is noted in the claim's timeline (`noteFollowUp`).
 * - Day 45: every sponsor is alerted "UNACCOUNTED Rs X" (a sponsor may phone the student).
 * - After day 45 a sponsor decides: the student RETURNS it (a student return, #69; once confirmed returns cover it the
 *   claim is RETURNED), it is DEDUCTED from what the student is paid next (ADJUSTED; only while they are still a student,
 *   so a graduated student can only return it or have it written off), or it is WRITTEN OFF (WO-, with a reason and two
 *   distinct persons). A write-off flags the student: every later claim needs a person to approve it (routing, #39).
 *
 * The student may return the money at any time; a claim whose money is all back is RETURNED whatever the day.
 *
 * Deductions (#72's spent less, and "deduct" here) are taken when money is set aside for the student's next claim: the
 * payment is smaller by what is owed, but never nothing (at least Rs 1 is paid, so the payment goes through the bank and
 * is confirmed like any other). If that claim then stops waiting to be paid, what was taken is owed again.
 *
 * Ledger, on the claim: a deduction moves paid_to_students → student_receivable (owed, not spent); taking it moves
 * student_receivable → paid_to_students on the claim it is taken from; a write-off moves paid_to_students →
 * write_off_expense.
 */
export class RecoveryError extends DomainError {
  constructor(code: "invalid" | "not_found" | "not_unaccounted" | "too_early" | "has_left", message: string) {
    super(code, message, { invalid: 400, not_found: 404, not_unaccounted: 409, too_early: 409, has_left: 409 }[code]);
  }
}

/** The smallest payment left after a deduction, in paise. */
export const MIN_PAYMENT_AFTER_DEDUCTION_PAISE = 100;
/** Days from day 0 to the approver's task and to the sponsors' alert. */
export const ASK_APPROVER_DAY = 30;
export const ALERT_SPONSORS_DAY = 45;

export interface Unaccounted {
  claimId: string; ref: string; studentPersonId: string; kind: "bill" | "proof"; amountPaise: number;
  dayZero: Date; askApproverAt: Date; alertSponsorsAt: Date;
}

interface Row { id: string; ref: string; student_person_id: string; claim_type: string; bill_clock_started_at: Date | null; proof_due_at: Date | null; status_changed_at: Date }

/** Overdue now: a bill past its (possibly extended) date, or a completion proof past due. */
const OVERDUE = "((c.status = 'bill_overdue' AND (c.bill_due_at IS NULL OR c.bill_due_at <= $1)) OR c.status = 'proof_overdue')";
const COLS = "c.id, c.ref, c.student_person_id, c.claim_type, c.bill_clock_started_at, c.proof_due_at, c.status_changed_at";

async function toUnaccounted(db: Db, r: Row): Promise<Unaccounted | null> {
  const amountPaise = (await sourceBalances(db, "claim", r.id)).paid_to_students ?? 0;
  if (amountPaise <= 0) return null;
  const kind = r.claim_type === "staged" ? "proof" as const : "bill" as const;
  const dayZero = kind === "bill" ? (r.bill_clock_started_at ?? r.status_changed_at) : addIstDays(r.proof_due_at ?? r.status_changed_at, -15);
  return {
    claimId: r.id, ref: r.ref, studentPersonId: r.student_person_id, kind, amountPaise,
    dayZero, askApproverAt: addIstDays(dayZero, ASK_APPROVER_DAY), alertSponsorsAt: addIstDays(dayZero, ALERT_SPONSORS_DAY),
  };
}

/** The claim's money not accounted for now, or null when it is not overdue or nothing of it is left with the student. */
export async function unaccountedOf(db: Db, claimId: string, now: Date): Promise<Unaccounted | null> {
  const r = (await db.query<Row>(`SELECT ${COLS} FROM claims c WHERE c.id = $2 AND ${OVERDUE}`, [now, claimId])).rows[0];
  return r ? toUnaccounted(db, r) : null;
}

/** The sponsors' list: claims past day 45, oldest first, with whether the student can still have it deducted. */
export async function listUnaccounted(db: Db, now = new Date(), limit = 200): Promise<(Unaccounted & { canDeduct: boolean; writeOffPending: boolean })[]> {
  const { rows } = await db.query<Row>(`SELECT ${COLS} FROM claims c WHERE ${OVERDUE} ORDER BY c.status_changed_at LIMIT 2000`, [now]);
  const out: (Unaccounted & { canDeduct: boolean; writeOffPending: boolean })[] = [];
  for (const r of rows) {
    const u = await toUnaccounted(db, r);
    if (!u || now < u.alertSponsorsAt) continue;
    const pending = await db.query("SELECT 1 FROM two_person_actions WHERE kind = 'writeoff' AND subject = $1 AND status = 'pending' AND expires_at > $2", [u.claimId, now]);
    out.push({ ...u, canDeduct: await stillStudying(db, u.studentPersonId), writeOffPending: pending.rows.length > 0 });
    if (out.length >= limit) break;
  }
  return out.sort((a, b) => a.alertSponsorsAt.getTime() - b.alertSponsorsAt.getTime());
}

/** A student who can still be paid (so a deduction can be taken): not graduated, expired or dropped out. */
export async function stillStudying(db: Db, personId: string): Promise<boolean> {
  const s = (await db.query<{ status: string }>("SELECT status FROM students WHERE person_id = $1", [personId])).rows[0];
  return s?.status === "active" || s?.status === "suspended";
}

/** A line in the claim's timeline (kind 'recovery'). */
export async function recoveryEvent(db: Db, claimId: string, by: { personId: string; role: StaffRole } | null, reason: string, now: Date): Promise<void> {
  await db.query(
    "INSERT INTO claim_events (claim_id, kind, actor_person_id, actor_role, reason, occurred_at) VALUES ($1,'recovery',$2,$3,$4,$5)",
    [claimId, by?.personId ?? null, by?.role ?? "system", reason, now],
  );
}

/** Who approved the claim (approvers or sponsors who moved it to approved); empty for an automatic approval. */
async function approversOf(db: Db, claimId: string): Promise<string[]> {
  const { rows } = await db.query<{ actor_person_id: string }>(
    `SELECT DISTINCT actor_person_id FROM claim_events
      WHERE claim_id = $1 AND kind = 'status' AND actor_role IN ('approver', 'sponsor') AND actor_person_id IS NOT NULL
        AND to_status = ANY($2)`, [claimId, APPROVING_STATUSES],
  );
  return rows.map((r) => r.actor_person_id);
}

export interface RecoveryClockReport { askedApprovers: number; alertedSponsors: number; failed: number }

/**
 * Every hour: day 30, the approver's task; day 45, the sponsors' alert. Each is sent once per claim (and per bill clock).
 * `claimIds` limits the pass to those claims.
 */
export async function runRecoveryClocks(pool: Pool, now = new Date(), keys: Keys = getKeys(), o: { claimIds?: string[] } = {}): Promise<RecoveryClockReport> {
  const report: RecoveryClockReport = { askedApprovers: 0, alertedSponsors: 0, failed: 0 };
  const { rows } = await pool.query<{ id: string }>(
    `SELECT c.id FROM claims c WHERE ${OVERDUE}
        AND COALESCE(c.bill_clock_started_at, c.proof_due_at - interval '16 days', c.status_changed_at) <= $1::timestamptz - interval '29 days'
        AND ($2::uuid[] IS NULL OR c.id = ANY($2))
      ORDER BY c.status_changed_at LIMIT 2000`, [now, o.claimIds ?? null],
  );
  for (const { id } of rows) {
    await withTransaction(pool, async (db) => {
      const locked = (await db.query("SELECT 1 FROM claims WHERE id = $1 FOR UPDATE SKIP LOCKED", [id])).rows.length > 0;
      if (!locked) return;
      const u = await unaccountedOf(db, id, now);
      if (!u || now < u.askApproverAt) return;
      const vars = { claim: u.ref, amount: rupeesText(u.amountPaise) };
      const clock = u.dayZero.getTime();
      if (now >= u.alertSponsorsAt) {
        const n = await notifyRole(db, "sponsor", { template: "recovery.unaccounted", vars, dedupeKey: `recovery.day45:${u.claimId}:${clock}` }, now);
        if (n > 0) {
          await recoveryEvent(db, u.claimId, null, `day ${ALERT_SPONSORS_DAY}: the sponsors were alerted, Rs ${vars.amount} unaccounted`, now);
          await appendAudit(db, { actorPersonId: null, actorRole: "system", action: "recovery.sponsors_alerted", entityType: "claim", entityId: u.claimId, reason: `Rs ${vars.amount}` }, keys);
          report.alertedSponsors++;
        }
      }
      // The approver's task is sent once, even when the job first sees the claim after day 45.
      const approvers = await approversOf(db, u.claimId);
      let asked = 0;
      if (approvers.length === 0) asked = await notifyRole(db, "approver", { template: "recovery.ask_student", vars, dedupeKey: `recovery.day30:${u.claimId}:${clock}` }, now);
      else for (const a of approvers) if (await notify(db, { personId: a, template: "recovery.ask_student", vars, dedupeKey: `recovery.day30:${u.claimId}:${clock}` }, now)) asked++;
      if (asked > 0) {
        await recoveryEvent(db, u.claimId, null, `day ${ASK_APPROVER_DAY}: ${approvers.length === 0 ? "the approvers were" : "the approver was"} asked to message the student`, now);
        await appendAudit(db, { actorPersonId: null, actorRole: "system", action: "recovery.approver_asked", entityType: "claim", entityId: u.claimId, reason: `Rs ${vars.amount}` }, keys);
        report.askedApprovers++;
      }
    }).catch((e: unknown) => {
      console.error(`recovery clock failed for ${id}:`, e instanceof Error ? e.message : e);
      report.failed++;
    });
  }
  return report;
}

const textOf = (s: string | undefined, what: string): string | null => {
  const t = s?.trim() ?? "";
  if (t === "") return null;
  if (t.length < 3 || t.length > 500) throw new RecoveryError("invalid", `${what}: 3 to 500 characters`);
  return t;
};

/**
 * An approver (or sponsor) follows up an overdue claim: a message to the student (in the app and by email), what came
 * of it (kept in the timeline only), or both.
 */
export async function noteFollowUp(
  pool: Pool, p: { claimId: string; by: { personId: string; role: Extract<StaffRole, "approver" | "sponsor"> }; message?: string; outcome?: string }, now = new Date(), keys: Keys = getKeys(),
): Promise<void> {
  const message = textOf(p.message, "The message");
  const outcome = textOf(p.outcome, "The outcome");
  if (!message && !outcome) throw new RecoveryError("invalid", "Write a message to the student, the outcome, or both");
  await withTransaction(pool, async (db) => {
    const c = await getClaim(db, p.claimId, { lock: true });
    if (!c) throw new RecoveryError("not_found", "Unknown claim");
    if (!(await unaccountedOf(db, c.id, now))) throw new RecoveryError("not_unaccounted", "This claim's money is not overdue to be accounted for");
    if (message) {
      await notify(db, { personId: c.studentPersonId, template: "recovery.message", vars: { claim: c.ref, message }, dedupeKey: `recovery.message:${c.id}:${now.getTime()}` }, now);
      await recoveryEvent(db, c.id, p.by, `message to the student: ${message}`, now);
    }
    if (outcome) await recoveryEvent(db, c.id, p.by, `outcome: ${outcome}`, now);
    await appendAudit(db, { actorPersonId: p.by.personId, actorRole: p.by.role, action: "recovery.follow_up", entityType: "claim", entityId: c.id, reason: [message && "message", outcome && "outcome"].filter(Boolean).join(" and ") }, keys);
  });
}

/** The claim must be past day 45 with money not accounted for. */
async function pastAlert(db: Db, c: Claim, now: Date): Promise<Unaccounted> {
  const u = await unaccountedOf(db, c.id, now);
  if (!u) throw new RecoveryError("not_unaccounted", "This claim has no money overdue to be accounted for");
  if (now < u.alertSponsorsAt) throw new RecoveryError("too_early", `Recovery is decided from day ${ALERT_SPONSORS_DAY}, ${u.alertSponsorsAt.toISOString().slice(0, 10)}`);
  return u;
}

/**
 * Opens a deduction: money the student owes, taken from what they are paid next. Runs in the caller's transaction.
 * The amount stops counting as paid to the student for this claim and is owed instead.
 */
export async function openDeduction(db: Db, p: { claim: Claim; amountPaise: number; reason: string; by: string }, now: Date): Promise<string> {
  const id = (await db.query<{ id: string }>(
    "INSERT INTO student_deductions (student_person_id, claim_id, amount_paise, reason, created_by, created_at) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
    [p.claim.studentPersonId, p.claim.id, p.amountPaise, p.reason, p.by, now],
  )).rows[0]!.id;
  await move(db, { kind: "deduction.open", ref: p.claim.ref, sourceType: "claim", sourceId: p.claim.id, createdBy: p.by, from: "paid_to_students", to: "student_receivable", amountPaise: p.amountPaise, memo: p.reason }, now);
  return id;
}

/** After day 45 a sponsor has the student return the money, or deducts it from their next payment (ADJUSTED). */
export async function decideUnaccounted(
  pool: Pool, p: { claimId: string; sponsorPersonId: string; method: "return" | "deduct" }, now = new Date(), keys: Keys = getKeys(),
): Promise<{ amountPaise: number; status: string }> {
  if (p.method !== "return" && p.method !== "deduct") throw new RecoveryError("invalid", "method: return or deduct");
  return withTransaction(pool, async (db) => {
    const c = await getClaim(db, p.claimId, { lock: true });
    if (!c) throw new RecoveryError("not_found", "Unknown claim");
    const u = await pastAlert(db, c, now);
    const by = { personId: p.sponsorPersonId, role: "sponsor" as const };
    const vars = { claim: c.ref, amount: rupeesText(u.amountPaise) };
    let status: string = c.status;
    if (p.method === "deduct") {
      if (!(await stillStudying(db, c.studentPersonId))) throw new RecoveryError("has_left", "The student is no longer paid by the fund: have it returned or write it off");
      await openDeduction(db, { claim: c, amountPaise: u.amountPaise, reason: `not accounted for on ${c.ref}`, by: p.sponsorPersonId }, now);
      await transition(db, { claimId: c.id, to: "adjusted", actor: { kind: "staff", ...by }, reason: `Rs ${vars.amount} to be deducted from the next payment` }, now, keys);
      await notify(db, { personId: c.studentPersonId, template: "recovery.deducted", vars, dedupeKey: `recovery.deducted:${c.id}` }, now);
      status = "adjusted";
    } else {
      await recoveryEvent(db, c.id, by, `the student was asked to return Rs ${vars.amount}`, now);
      await notify(db, { personId: c.studentPersonId, template: "recovery.return_requested", vars, dedupeKey: `recovery.return:${c.id}:${now.getTime()}` }, now);
    }
    await appendAudit(db, { actorPersonId: p.sponsorPersonId, actorRole: "sponsor", action: "recovery.decided", entityType: "claim", entityId: c.id, reason: `${p.method} Rs ${vars.amount}` }, keys);
    return { amountPaise: u.amountPaise, status };
  });
}

/** After a student return is confirmed (same transaction): an overdue claim whose money is all back is RETURNED. */
export async function closeIfReturned(db: Db, claimId: string, now: Date, keys: Keys): Promise<void> {
  const c = await getClaim(db, claimId, { lock: true });
  if (c?.status !== "bill_overdue" && c?.status !== "proof_overdue") return;
  const b = await sourceBalances(db, "claim", c.id);
  if ((b.paid_to_students ?? 0) > 0 || (b.returns_unconfirmed ?? 0) > 0) return;
  await transition(db, { claimId: c.id, to: "returned", actor: { kind: "system" }, reason: "the money was returned" }, now, keys);
}

// ---------- write-off: two persons ----------

/** A sponsor asks to write the money off, with a reason; a second sponsor approves it (`POST /api/approvals/{id}/approve`). */
export async function requestWriteOff(pool: Pool, p: { claimId: string; sponsorPersonId: string; reason: string }, now = new Date(), keys: Keys = getKeys()): Promise<{ pendingId: string; amountPaise: number }> {
  const reason = textOf(p.reason, "The reason");
  if (!reason) throw new RecoveryError("invalid", "Say why it is written off (3 to 500 characters)");
  return withTransaction(pool, async (db) => {
    const c = await getClaim(db, p.claimId, { lock: true });
    if (!c) throw new RecoveryError("not_found", "Unknown claim");
    const u = await pastAlert(db, c, now);
    const pendingId = await requestAction(db, { kind: "writeoff", initiatedBy: p.sponsorPersonId, subject: c.id, payload: { claimId: c.id, amountPaise: u.amountPaise }, reason }, now, keys);
    await recoveryEvent(db, c.id, { personId: p.sponsorPersonId, role: "sponsor" }, `write-off of Rs ${rupeesText(u.amountPaise)} asked for, waiting for a second sponsor: ${reason}`, now);
    return { pendingId, amountPaise: u.amountPaise };
  });
}

/**
 * The second sponsor approves: the money still not accounted for now (it may be less than asked, if some came back) is
 * booked as an expense under a WO- reference, the claim is WRITTEN OFF and the student is flagged.
 */
export const approveWriteOff = (pool: Pool, p: { id: string; approvedBy: string }, now = new Date(), keys: Keys = getKeys()) =>
  approveAndExecute(pool, p, async (db, a: PendingAction) => {
    const claimId = String(a.payload.claimId);
    const c = await getClaim(db, claimId, { lock: true });
    if (!c) throw new RecoveryError("not_found", "Unknown claim");
    const u = await pastAlert(db, c, now);
    const ref = await nextReference(db, "writeoff", now);
    const reason = a.reason ?? "";
    const id = (await db.query<{ id: string }>(
      "INSERT INTO write_offs (ref, claim_id, amount_paise, reason, requested_by, approved_by, action_id, written_off_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id",
      [ref, c.id, u.amountPaise, reason, a.initiatedBy, p.approvedBy, a.id, now],
    )).rows[0]!.id;
    await move(db, { kind: "write_off", ref, sourceType: "claim", sourceId: c.id, createdBy: p.approvedBy, from: "paid_to_students", to: "write_off_expense", amountPaise: u.amountPaise, memo: reason }, now);
    await transition(db, { claimId: c.id, to: "written_off", actor: { kind: "staff", personId: p.approvedBy, role: "sponsor" }, reason: `${ref}: ${reason}` }, now, keys);
    await flagStudent(db, { personId: c.studentPersonId, reason: "write_off", claimId: c.id }, now, keys);
    await appendAudit(db, { actorPersonId: p.approvedBy, actorRole: "sponsor", action: "recovery.written_off", entityType: "write_off", entityId: id, reason: `${ref} ${c.ref} Rs ${rupeesText(u.amountPaise)}: ${reason}` }, keys);
    await notify(db, { personId: c.studentPersonId, template: "recovery.written_off", vars: { claim: c.ref, amount: rupeesText(u.amountPaise) }, dedupeKey: `recovery.written_off:${c.id}` }, now);
    return { ref, amountPaise: u.amountPaise };
  }, now, keys);

// ---------- deductions taken from the next payment ----------

/** What is still owed on the student's open deductions, oldest first (locked). */
async function openDeductions(db: Db, studentPersonId: string): Promise<{ id: string; claimId: string; leftPaise: number }[]> {
  const { rows } = await db.query<{ id: string; claim_id: string; amount_paise: string; taken: string }>(
    `SELECT d.id, d.claim_id, d.amount_paise,
            (SELECT COALESCE(sum(t.amount_paise), 0) FROM deduction_takings t WHERE t.deduction_id = d.id AND t.undone_at IS NULL) AS taken
       FROM student_deductions d WHERE d.student_person_id = $1 AND d.status = 'open' ORDER BY d.created_at, d.id FOR UPDATE`, [studentPersonId],
  );
  return rows.map((r) => ({ id: r.id, claimId: r.claim_id, leftPaise: Number(r.amount_paise) - Number(r.taken) })).filter((d) => d.leftPaise > 0);
}

/** How much of `duePaise` would be taken for the student's open deductions (nothing is written). */
export async function deductionToTake(db: Db, studentPersonId: string, duePaise: number): Promise<number> {
  const room = Math.max(0, duePaise - MIN_PAYMENT_AFTER_DEDUCTION_PAISE);
  const owed = (await openDeductions(db, studentPersonId)).reduce((s, d) => s + d.leftPaise, 0);
  return Math.min(room, owed);
}

/**
 * Takes `amountPaise` of the student's open deductions from claim `c` (its money was just set aside, smaller by this).
 * Runs in the funding transaction; the student is told what was taken.
 */
export async function takeDeductions(db: Db, c: Claim, amountPaise: number, cashPaise: number, now: Date): Promise<void> {
  let left = amountPaise;
  const from: string[] = [];
  for (const d of await openDeductions(db, c.studentPersonId)) {
    if (left <= 0) break;
    const take = Math.min(left, d.leftPaise);
    await db.query("INSERT INTO deduction_takings (deduction_id, claim_id, amount_paise, taken_at) VALUES ($1,$2,$3,$4)", [d.id, c.id, take, now]);
    if (take === d.leftPaise) await db.query("UPDATE student_deductions SET status = 'applied' WHERE id = $1", [d.id]);
    const owedOn = (await db.query<{ ref: string }>("SELECT ref FROM claims WHERE id = $1", [d.claimId])).rows[0]!.ref;
    await move(db, { kind: "deduction.take", ref: c.ref, sourceType: "claim", sourceId: c.id, createdBy: null, from: "student_receivable", to: "paid_to_students", amountPaise: take, memo: `owed on ${owedOn}` }, now);
    from.push(owedOn);
    left -= take;
  }
  if (amountPaise > 0) {
    await notify(db, {
      personId: c.studentPersonId, template: "deduction.taken",
      vars: { claim: c.ref, amount: rupeesText(amountPaise), paid: rupeesText(cashPaise), from: from.join(", ") }, dedupeKey: `deduction.taken:${c.id}:${now.getTime()}`,
    }, now);
  }
}

/** The claim no longer waits to be paid (cancelled, expired, back to waiting for funds): what was taken from it is owed again. */
export async function undoTakings(db: Db, claimId: string, now: Date): Promise<void> {
  const { rows } = await db.query<{ id: string; deduction_id: string; amount_paise: string }>(
    "SELECT id, deduction_id, amount_paise FROM deduction_takings WHERE claim_id = $1 AND undone_at IS NULL FOR UPDATE", [claimId],
  );
  if (rows.length === 0) return;
  const ref = (await db.query<{ ref: string }>("SELECT ref FROM claims WHERE id = $1", [claimId])).rows[0]!.ref;
  for (const t of rows) {
    await db.query("UPDATE deduction_takings SET undone_at = $2 WHERE id = $1", [t.id, now]);
    await db.query("UPDATE student_deductions SET status = 'open' WHERE id = $1 AND status = 'applied'", [t.deduction_id]);
    await move(db, { kind: "deduction.undo", ref, sourceType: "claim", sourceId: claimId, createdBy: null, from: "paid_to_students", to: "student_receivable", amountPaise: Number(t.amount_paise), memo: "the claim is not paid now" }, now);
  }
}
