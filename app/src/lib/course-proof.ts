import type { Pool } from "pg";
import { appendAudit } from "./audit";
import { getClaim, transition } from "./claims";
import { getKeys } from "./crypto";
import type { Keys } from "./crypto";
import type { Db } from "./db-types";
import { uploadDocument } from "./documents";
import type { Uploaded } from "./documents";
import { DomainError } from "./domain-error";
import { fundApprovedClaim } from "./funds";
import { notify } from "./notifications";
import type { RequestCtx } from "./request-context";
import { addIstDays, lastDayBefore } from "./time";
import { withTransaction } from "./tx";
import type { Scanner } from "./virus-scan";

/**
 * Course completion proof (issue #74, plan v0 section 3, courses).
 *
 * After a course's first part is paid the claim is AWAITING COMPLETION PROOF. The student uploads the certificate,
 * result or completion letter before `proof_due_at` (course end + `course_proof_due_days` [30], India time); reminders
 * go 7 days before and on the last day. A sponsor reviews it:
 * - verified: part 2 (the rest of the approved amount) is set aside and the claim is READY TO PAY, or waits for funds;
 *   once paid and confirmed the claim is SETTLED (payments.ts);
 * - rejected, with what is wrong: back to the student, who can upload again before the due date (after it, PROOF OVERDUE).
 * Past the due date with no proof the claim is PROOF OVERDUE: new claims are blocked (not Emergency, checked live
 * against the date) and part 2 is never paid; the part already paid goes to recovery (#73).
 */
export class ProofError extends DomainError {
  constructor(code: "invalid" | "not_found" | "not_course" | "not_open" | "too_late" | "not_submitted", message: string) {
    super(code, message, { invalid: 400, not_found: 404, not_course: 409, not_open: 409, too_late: 409, not_submitted: 409 }[code]);
  }
}

const dueOf = async (db: Db, claimId: string) =>
  (await db.query<{ proof_due_at: Date | null }>("SELECT proof_due_at FROM claims WHERE id = $1", [claimId])).rows[0]?.proof_due_at ?? null;

/** The student uploads the completion proof (before the due date): PROOF SUBMITTED, for a sponsor to review. */
export async function uploadProof(
  pool: Pool, p: { studentPersonId: string; claimId: string; file: Buffer }, ctx: RequestCtx = {}, now = new Date(), deps: { scanner?: Scanner } = {}, keys: Keys = getKeys(),
): Promise<Uploaded> {
  const guard = async (db: Db) => {
    const c = await getClaim(db, p.claimId, { lock: true });
    if (!c || c.studentPersonId !== p.studentPersonId) throw new ProofError("not_found", "Unknown claim");
    if (c.claimType !== "staged") throw new ProofError("not_course", "Only a course paid in two parts needs a completion proof");
    if (c.status !== "awaiting_completion_proof") throw new ProofError("not_open", c.status === "proof_overdue" ? "The completion proof is overdue. Please contact the fund." : "This claim is not waiting for a completion proof");
    const due = await dueOf(db, c.id);
    if (due && now >= due) throw new ProofError("too_late", `The completion proof was due by the end of ${lastDayBefore(due)}`);
    await transition(db, { claimId: c.id, to: "proof_submitted", actor: { kind: "student", personId: p.studentPersonId }, reason: "completion proof uploaded" }, now, keys);
  };
  return uploadDocument(pool, { ownerPersonId: p.studentPersonId, uploadedBy: p.studentPersonId, kind: "completion_proof", subjectType: "claim", subjectId: p.claimId, file: p.file, guard }, ctx, now, deps, keys);
}

/**
 * A sponsor reviews the proof. Verified: part 2 is set aside (READY TO PAY) or queued for funds. Rejected (with what is
 * wrong): back to the student before the due date, PROOF OVERDUE after it.
 */
export async function reviewProof(
  pool: Pool, p: { claimId: string; sponsorPersonId: string; verified: boolean; note?: string }, now = new Date(), keys: Keys = getKeys(),
): Promise<{ status: "ready_to_pay" | "waiting_for_funds" | "awaiting_completion_proof" | "proof_overdue" }> {
  const note = p.note?.trim() || null;
  if (note && note.length > 500) throw new ProofError("invalid", "The note can be at most 500 characters");
  if (!p.verified && (!note || note.length < 3)) throw new ProofError("invalid", "Say what is wrong with the proof (3 to 500 characters)");
  const actor = { kind: "staff" as const, personId: p.sponsorPersonId, role: "sponsor" as const };
  return withTransaction(pool, async (db) => {
    const c = await getClaim(db, p.claimId, { lock: true });
    if (!c) throw new ProofError("not_found", "Unknown claim");
    if (c.claimType !== "staged" || c.status !== "proof_submitted") throw new ProofError("not_submitted", "This claim has no completion proof waiting to be reviewed");
    await db.query("INSERT INTO course_proof_reviews (claim_id, outcome, note, reviewed_by, reviewed_at) VALUES ($1,$2,$3,$4,$5)", [c.id, p.verified ? "verified" : "rejected", note, p.sponsorPersonId, now]);
    await appendAudit(db, { actorPersonId: p.sponsorPersonId, actorRole: "sponsor", action: p.verified ? "proof.verified" : "proof.rejected", entityType: "claim", entityId: c.id, reason: note }, keys);
    if (p.verified) {
      const status = await fundApprovedClaim(db, { claimId: c.id, actor }, now, keys); // part 2 (amountDueNow knows part 1 is paid)
      await notify(db, { personId: c.studentPersonId, template: "proof.verified", vars: { claim: c.ref }, dedupeKey: `proof.verified:${c.id}` }, now);
      return { status };
    }
    const due = await dueOf(db, c.id);
    const late = due !== null && now >= due;
    const to = late ? "proof_overdue" as const : "awaiting_completion_proof" as const;
    await transition(db, { claimId: c.id, to, actor, reason: `proof rejected: ${note}` }, now, keys);
    await notify(db, { personId: c.studentPersonId, template: late ? "proof.rejected_late" : "proof.rejected", vars: { claim: c.ref, reason: note!.slice(0, 120), date: due ? lastDayBefore(due) : "" }, dedupeKey: `proof.rejected:${c.id}:${now.getTime()}` }, now);
    return { status: to };
  });
}

export interface ProofClockReport { reminded: number; overdue: number; failed: number }

/**
 * Every few minutes: a reminder 7 days before the due date and one on the last day, then PROOF OVERDUE once it has
 * passed. A proof under review is not overdue (the student did their part); if it is then rejected late, it is.
 */
export async function runProofClocks(pool: Pool, now = new Date(), keys: Keys = getKeys()): Promise<ProofClockReport> {
  const report: ProofClockReport = { reminded: 0, overdue: 0, failed: 0 };
  const { rows } = await pool.query<{ id: string }>(
    "SELECT id FROM claims WHERE status = 'awaiting_completion_proof' AND proof_due_at IS NOT NULL AND proof_due_at <= $1::timestamptz + interval '8 days' ORDER BY proof_due_at LIMIT 2000", [now],
  );
  for (const { id } of rows) {
    await withTransaction(pool, async (db) => {
      const c = (await db.query<{ id: string; ref: string; student_person_id: string; status: string; proof_due_at: Date }>(
        "SELECT id, ref, student_person_id, status, proof_due_at FROM claims WHERE id = $1 FOR UPDATE SKIP LOCKED", [id],
      )).rows[0];
      if (!c || c.status !== "awaiting_completion_proof") return;
      const due = c.proof_due_at;
      const vars = { claim: c.ref, date: lastDayBefore(due) };
      if (now >= due) {
        await transition(db, { claimId: c.id, to: "proof_overdue", actor: { kind: "system" }, reason: "the completion proof was not uploaded in time" }, now, keys);
        await notify(db, { personId: c.student_person_id, template: "proof.overdue", vars, dedupeKey: `proof.overdue:${c.id}` }, now);
        report.overdue++;
      } else if (now >= addIstDays(due, -1)) {
        if (await notify(db, { personId: c.student_person_id, template: "proof.due_today", vars, dedupeKey: `proof.remind:${c.id}:last` }, now)) report.reminded++;
      } else if (now >= addIstDays(due, -7)) {
        if (await notify(db, { personId: c.student_person_id, template: "proof.reminder", vars, dedupeKey: `proof.remind:${c.id}:week` }, now)) report.reminded++;
      }
    }).catch((e: unknown) => {
      console.error(`proof clock failed for ${id}:`, e instanceof Error ? e.message : e);
      report.failed++;
    });
  }
  return report;
}
