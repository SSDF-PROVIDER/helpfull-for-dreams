import { APPROVING_STATUSES } from "./claim-status";
import type { Pool } from "pg";
import { appendAudit } from "./audit";
import { getClaim, transition } from "./claims";
import type { Claim } from "./claims";
import { getKeys } from "./crypto";
import type { Keys } from "./crypto";
import type { Db } from "./db-types";
import { uploadDocument } from "./documents";
import type { Uploaded } from "./documents";
import { DomainError } from "./domain-error";
import { notify } from "./notifications";
import type { TemplateKey } from "./notification-templates";
import type { RequestCtx } from "./request-context";
import { ruleSetVersion } from "./settings";
import { addIstDays, deadlineAfterDays, lastDayBefore } from "./time";
import { withTransaction } from "./tx";
import type { Scanner } from "./virus-scan";

/**
 * The bill clock of an advance (issue #71, plan v0 section 7).
 *
 * Day 0 is the day the payment is confirmed (PAID). The student has until the end of day 14 [default] India time to
 * upload the bill (`bill_due_at` is the start of the next Indian day). A reminder goes on day 7, and on day 12 a
 * warning that also goes by SMS; reminders wait out quiet hours (9 PM to 8 AM). From `bill_due_at` new claims are
 * blocked, checked live when a claim is started or submitted (not Emergency), and the claim moves to BILL OVERDUE.
 *
 * A reminder that could not be delivered (SMS or email down) stops the clock: the student was not warned. It is sent
 * again; once one gets through, the deadline moves on by the time the clock stood still.
 *
 * Uploading the bill moves the claim to BILL SUBMITTED, which lifts the block provisionally until the bill is checked
 * (#72). It is allowed from PAID and from BILL OVERDUE.
 */
export class BillError extends DomainError {
  constructor(code: "not_found" | "not_advance" | "not_open", message: string) {
    super(code, message, { not_found: 404, not_advance: 409, not_open: 409 }[code]);
  }
}

/** Statuses in which the student can upload the bill. */
export const BILL_UPLOADABLE = ["paid", "bill_overdue"] as const;

/** When the two reminders are due for a deadline: halfway (day 7 of 14) and 2 days before the end (day 12 of 14). */
export function billReminderTimes(dueAt: Date, graceDays: number): { first: Date; second: Date | null } {
  return { first: addIstDays(dueAt, -Math.ceil((graceDays + 1) / 2)), second: graceDays >= 4 ? addIstDays(dueAt, -3) : null };
}

const graceOf = async (db: Db, c: Pick<Claim, "ruleVersion">) => (await ruleSetVersion(db, c.ruleVersion))!.values.bill_grace_days;

export async function clockEvent(db: Db, claimId: string, reason: string, now: Date, keys: Keys): Promise<void> {
  await db.query("INSERT INTO claim_events (claim_id, kind, actor_role, reason, occurred_at) VALUES ($1,'bill_clock','system',$2,$3)", [claimId, reason, now]);
  await appendAudit(db, { actorPersonId: null, actorRole: "system", action: "claim.bill_clock", entityType: "claim", entityId: claimId, reason }, keys);
}

/** Day 0: an advance's payment is confirmed. Runs in the confirming transaction. A payment made again after a return starts a new clock. */
export async function startBillClock(db: Db, c: Claim, now: Date, keys: Keys): Promise<Date> {
  const grace = await graceOf(db, c);
  const due = deadlineAfterDays(now, grace);
  await db.query("UPDATE claims SET bill_clock_started_at = $3, bill_due_at = $2, bill_clock_paused_at = NULL WHERE id = $1", [c.id, due, now]);
  await clockEvent(db, c.id, `bill due by the end of ${lastDayBefore(due)}`, now, keys);
  await notify(db, { personId: c.studentPersonId, template: "bill.upload_within", vars: { claim: c.ref, date: lastDayBefore(due) }, dedupeKey: `bill.start:${c.id}:${due.getTime()}` }, now);
  return due;
}

type Outcome = "ok" | "failed" | "pending";
interface ReminderRow { id: string; template: TemplateKey; created_at: Date; outcome: Outcome }

/** This clock's reminders (keyed by the claim and the clock's start), oldest first, and whether each reached the student (every channel sent, or nothing to send it to). */
const reminderKey = (c: { id: string; bill_clock_started_at: Date }) => `bill.remind:${c.id}:${c.bill_clock_started_at.getTime()}:`;
async function remindersOf(db: Db, c: { id: string; student_person_id: string; bill_clock_started_at: Date }): Promise<ReminderRow[]> {
  return (await db.query<ReminderRow>(
    `SELECT n.id, n.template, n.created_at,
            CASE WHEN bool_or(d.status = 'failed') THEN 'failed' WHEN bool_or(d.status = 'queued') THEN 'pending' ELSE 'ok' END AS outcome
       FROM notifications n LEFT JOIN notification_deliveries d ON d.notification_id = n.id
      WHERE n.person_id = $1 AND n.dedupe_key LIKE $2
      GROUP BY n.id ORDER BY n.created_at, n.id`,
    [c.student_person_id, `${reminderKey(c)}%`],
  )).rows;
}

export interface BillClockReport { reminded: number; paused: number; resumed: number; resent: number; overdue: number; failed: number }

/**
 * Every few minutes: reminders, the pause when a reminder failed, and BILL OVERDUE once the time is up. Decided from
 * the stored deadline and what was already sent, so a second run changes nothing and it catches up after downtime.
 */
export async function runBillClocks(pool: Pool, now = new Date(), keys: Keys = getKeys()): Promise<BillClockReport> {
  const report: BillClockReport = { reminded: 0, paused: 0, resumed: 0, resent: 0, overdue: 0, failed: 0 };
  // An extension (#72) that ran out on an overdue claim blocks again: the student is told once more.
  const ended = await pool.query<{ id: string; ref: string; student_person_id: string; bill_due_at: Date }>(
    "SELECT id, ref, student_person_id, bill_due_at FROM claims WHERE status = 'bill_overdue' AND bill_extended_at IS NOT NULL AND bill_due_at <= $1 AND bill_due_at > bill_extended_at", [now],
  );
  for (const c of ended.rows) {
    if (await notify(pool, { personId: c.student_person_id, template: "claims.blocked", vars: { claim: c.ref }, dedupeKey: `bill.blocked:${c.id}:${c.bill_due_at.getTime()}` }, now)) report.overdue++;
  }
  const { rows } = await pool.query<{ id: string }>("SELECT id FROM claims WHERE status = 'paid' AND claim_type = 'advance' AND bill_due_at IS NOT NULL ORDER BY bill_due_at LIMIT 2000");
  for (const { id } of rows) {
    await withTransaction(pool, async (db) => {
      const c = (await db.query<{ id: string; ref: string; student_person_id: string; status: string; rule_version: number; bill_clock_started_at: Date; bill_due_at: Date; bill_clock_paused_at: Date | null }>(
        "SELECT id, ref, student_person_id, status, rule_version, bill_clock_started_at, bill_due_at, bill_clock_paused_at FROM claims WHERE id = $1 FOR UPDATE SKIP LOCKED", [id],
      )).rows[0];
      if (!c || c.status !== "paid" || !c.bill_due_at) return; // locked elsewhere (next run), or moved since
      const reminders = await remindersOf(db, c);
      const last = [...reminders].reverse().find((r) => r.outcome !== "pending");
      const waiting = reminders.some((r) => r.outcome === "pending");
      const remind = async (template: TemplateKey, key: string) =>
        (await notify(db, { personId: c.student_person_id, template, vars: { claim: c.ref }, dedupeKey: `${reminderKey(c)}${key}` }, now)) !== null;

      // A reminder that did not reach the student stops the clock; it is sent again until one gets through.
      if (last?.outcome === "failed" && !waiting) {
        if (!c.bill_clock_paused_at) {
          await db.query("UPDATE claims SET bill_clock_paused_at = $2 WHERE id = $1", [c.id, now]);
          await clockEvent(db, c.id, "clock paused: a bill reminder could not be delivered", now, keys);
          report.paused++;
        }
        if (await remind(last.template, `resend-${reminders.length}`)) report.resent++;
        return;
      }
      if (c.bill_clock_paused_at && last?.outcome === "ok" && last.created_at >= c.bill_clock_paused_at) {
        const due = new Date(c.bill_due_at.getTime() + (now.getTime() - c.bill_clock_paused_at.getTime()));
        await db.query("UPDATE claims SET bill_due_at = $2, bill_clock_paused_at = NULL WHERE id = $1", [c.id, due]);
        await clockEvent(db, c.id, `clock running again (reminders are delivered); bill now due by the end of ${lastDayBefore(due)}`, now, keys);
        c.bill_due_at = due; c.bill_clock_paused_at = null;
        report.resumed++;
      }
      if (c.bill_clock_paused_at) return;

      const t = billReminderTimes(c.bill_due_at, await graceOf(db, { ruleVersion: c.rule_version }));
      if (now >= c.bill_due_at) {
        await transition(db, { claimId: c.id, to: "bill_overdue", actor: { kind: "system" }, reason: "the bill was not uploaded in time" }, now, keys);
        await notify(db, { personId: c.student_person_id, template: "claims.blocked", vars: { claim: c.ref }, dedupeKey: `bill.blocked:${c.id}:${c.bill_due_at.getTime()}` }, now);
        report.overdue++;
        return;
      }
      if (t.second && now >= t.second) { if (await remind("bill.due_soon", "second")) report.reminded++; }
      else if (now >= t.first) { if (await remind("bill.reminder", "first")) report.reminded++; }
    }).catch((e: unknown) => {
      // One claim that cannot be handled is logged and counted; it never stops the others.
      console.error(`bill clock failed for ${id}:`, e instanceof Error ? e.message : e);
      report.failed++;
    });
  }
  return report;
}

/** The student uploads the bill of an advance: the claim is BILL SUBMITTED and the block is lifted until the bill is checked. */
export async function uploadBill(
  pool: Pool, p: { studentPersonId: string; claimId: string; file: Buffer }, ctx: RequestCtx = {}, now = new Date(), deps: { scanner?: Scanner } = {}, keys: Keys = getKeys(),
): Promise<Uploaded> {
  // Checked and moved inside the upload's own transaction, holding the claim's row lock: the bill and the move land together.
  const guard = async (db: Db) => {
    const c = await getClaim(db, p.claimId, { lock: true });
    if (!c || c.studentPersonId !== p.studentPersonId) throw new BillError("not_found", "Unknown claim");
    if (c.claimType !== "advance") throw new BillError("not_advance", "Only an advance needs a bill after it is paid");
    if (c.status === "paid_unconfirmed") throw new BillError("not_open", "The payment is still being confirmed. You can upload the bill once it is; your 14 days start then.");
    if (!(BILL_UPLOADABLE as readonly string[]).includes(c.status)) throw new BillError("not_open", "This claim is not waiting for a bill");
    await transition(db, { claimId: c.id, to: "bill_submitted", actor: { kind: "student", personId: p.studentPersonId }, reason: "bill uploaded" }, now, keys);
    await db.query("UPDATE claims SET bill_clock_paused_at = NULL WHERE id = $1", [c.id]);
  };
  return uploadDocument(pool, { ownerPersonId: p.studentPersonId, uploadedBy: p.studentPersonId, kind: "bill", subjectType: "claim", subjectId: p.claimId, file: p.file, guard }, ctx, now, deps, keys);
}

/** Final-year students with an open bill or course proof, and who approved each claim: told before graduation. */
export async function openBillsOf(db: Db, studentPersonId: string): Promise<{ id: string; ref: string; approvers: string[] }[]> {
  const { rows } = await db.query<{ id: string; ref: string; approvers: string[] | null }>(
    `SELECT c.id, c.ref,
            (SELECT array_agg(DISTINCT e.actor_person_id) FROM claim_events e
              WHERE e.claim_id = c.id AND e.kind = 'status' AND e.actor_role IN ('approver', 'sponsor')
                AND e.to_status = ANY($2)) AS approvers
       FROM claims c
      WHERE c.student_person_id = $1
        AND ((c.claim_type = 'advance' AND c.status IN ('paid', 'bill_overdue', 'bill_submitted'))
          OR (c.claim_type = 'staged' AND c.status IN ('awaiting_completion_proof', 'proof_submitted', 'proof_overdue')))
      ORDER BY c.created_at`, [studentPersonId, APPROVING_STATUSES],
  );
  return rows.map((r) => ({ id: r.id, ref: r.ref, approvers: r.approvers ?? [] }));
}
