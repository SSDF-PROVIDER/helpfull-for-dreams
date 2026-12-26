import type { Pool } from "pg";
import { appendAudit } from "./audit";
import { getClaim, transition } from "./claims";
import { decryptValue, encryptValue, getKeys } from "./crypto";
import type { Keys } from "./crypto";
import type { Db } from "./db-types";
import { uploadDocument } from "./documents";
import type { Uploaded } from "./documents";
import { DomainError } from "./domain-error";
import { fundApprovedClaim } from "./funds";
import { notify } from "./notifications";
import { dataKey } from "./personal-data";
import type { RequestCtx } from "./request-context";
import { addIstDays, lastDayBefore } from "./time";
import { withTransaction } from "./tx";
import type { Scanner } from "./virus-scan";

/**
 * Course completion proof (issue #74, plan v0 section 3, courses).
 *
 * After a course's first part is paid the claim is AWAITING COMPLETION PROOF. The student sends the certificate,
 * result or completion letter, a written learning reflection (requirements v1.1, section 6: what they found, tried and
 * will do next; effort counts, not marks), or both, before `proof_due_at` (course end + `course_proof_due_days` [30], India time); reminders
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

/** The learning reflection's questions (requirements v1.1, section 6). An unsuccessful attempt is a fine answer. */
export const REFLECTION_QUESTIONS = {
  gap: "What gap in your learning or skills did you discover?",
  attempted: "What did you try in order to close it?",
  changed: "What did you think before that changed?",
  difficult: "What is still difficult?",
  next: "What will you explore or learn next?",
} as const;
export type ReflectionKey = keyof typeof REFLECTION_QUESTIONS;
export type ReflectionAnswers = Record<ReflectionKey, string>;
export const REFLECTION_KEYS = Object.keys(REFLECTION_QUESTIONS) as ReflectionKey[];
export const REFLECTION_LIMITS = { min: 3, max: 1500 } as const;
const REFLECTION_FIELD = "course_reflection";

/** Trimmed answers, or the questions that are missing or too long. */
export function checkReflection(input: Partial<Record<string, unknown>>): { answers: ReflectionAnswers; problems: ReflectionKey[] } {
  const answers = {} as ReflectionAnswers;
  const problems: ReflectionKey[] = [];
  for (const key of REFLECTION_KEYS) {
    const v = typeof input[key] === "string" ? (input[key] as string).trim() : "";
    answers[key] = v;
    if (v.length < REFLECTION_LIMITS.min || v.length > REFLECTION_LIMITS.max) problems.push(key);
  }
  return { answers, problems };
}

/**
 * Checks the claim may take a completion proof of this kind now, and moves it to PROOF SUBMITTED. A claim already
 * PROOF SUBMITTED takes the other kind too (a certificate and a reflection), but not a second one of the same kind.
 */
/** Which kinds of completion proof the student can still send now (the same rules as openForProof). */
export async function proofOptions(db: Db, claimId: string, now = new Date()): Promise<{ certificate: boolean; reflection: boolean }> {
  const c = (await db.query<{ status: string; claim_type: string; status_changed_at: Date; proof_due_at: Date | null }>(
    "SELECT status, claim_type, status_changed_at, proof_due_at FROM claims WHERE id = $1", [claimId],
  )).rows[0];
  if (!c || c.claim_type !== "staged") return { certificate: false, reflection: false };
  const open = !c.proof_due_at || now < c.proof_due_at;
  if (c.status === "awaiting_completion_proof") return { certificate: open, reflection: open };
  if (c.status !== "proof_submitted" || !open) return { certificate: false, reflection: false };
  const [r, d] = await Promise.all([
    db.query("SELECT 1 FROM course_reflections WHERE claim_id = $1 AND submitted_at >= $2 LIMIT 1", [claimId, c.status_changed_at]),
    db.query("SELECT 1 FROM documents WHERE subject_type = 'claim' AND subject_id = $1 AND kind = 'completion_proof' AND created_at >= $2 LIMIT 1", [claimId, c.status_changed_at]),
  ]);
  return { certificate: d.rows.length === 0, reflection: r.rows.length === 0 };
}

async function openForProof(db: Db, p: { studentPersonId: string; claimId: string }, kind: "certificate" | "reflection", now: Date, keys: Keys): Promise<void> {
  const c = await getClaim(db, p.claimId, { lock: true });
  if (!c || c.studentPersonId !== p.studentPersonId) throw new ProofError("not_found", "Unknown claim");
  if (c.claimType !== "staged") throw new ProofError("not_course", "Only a course paid in two parts needs a completion proof");
  const due = await dueOf(db, c.id);
  const late = due !== null && now >= due;
  if (c.status === "proof_submitted") {
    if (late) throw new ProofError("too_late", `The completion proof was due by the end of ${lastDayBefore(due!)}`);
    const since = (await db.query<{ status_changed_at: Date }>("SELECT status_changed_at FROM claims WHERE id = $1", [c.id])).rows[0]!.status_changed_at;
    const sent = kind === "reflection"
      ? await db.query("SELECT 1 FROM course_reflections WHERE claim_id = $1 AND submitted_at >= $2 LIMIT 1", [c.id, since])
      : await db.query("SELECT 1 FROM documents WHERE subject_type = 'claim' AND subject_id = $1 AND kind = 'completion_proof' AND created_at >= $2 LIMIT 1", [c.id, since]);
    if (sent.rows.length > 0) throw new ProofError("not_open", kind === "reflection" ? "You have already sent your reflection. A sponsor checks it next." : "You have already sent a completion proof. A sponsor checks it next.");
    return;
  }
  if (c.status !== "awaiting_completion_proof") throw new ProofError("not_open", c.status === "proof_overdue" ? "The completion proof is overdue. Please contact the fund." : "This claim is not waiting for a completion proof");
  if (late) throw new ProofError("too_late", `The completion proof was due by the end of ${lastDayBefore(due!)}`);
  await transition(db, { claimId: c.id, to: "proof_submitted", actor: { kind: "student", personId: p.studentPersonId }, reason: kind === "reflection" ? "learning reflection sent" : "completion proof uploaded" }, now, keys);
}

const dueOf = async (db: Db, claimId: string) =>
  (await db.query<{ proof_due_at: Date | null }>("SELECT proof_due_at FROM claims WHERE id = $1", [claimId])).rows[0]?.proof_due_at ?? null;

/** The student uploads the completion proof (before the due date): PROOF SUBMITTED, for a sponsor to review. */
export async function uploadProof(
  pool: Pool, p: { studentPersonId: string; claimId: string; file: Buffer }, ctx: RequestCtx = {}, now = new Date(), deps: { scanner?: Scanner } = {}, keys: Keys = getKeys(),
): Promise<Uploaded> {
  const guard = (db: Db) => openForProof(db, p, "certificate", now, keys);
  return uploadDocument(pool, { ownerPersonId: p.studentPersonId, uploadedBy: p.studentPersonId, kind: "completion_proof", subjectType: "claim", subjectId: p.claimId, file: p.file, guard }, ctx, now, deps, keys);
}

/** The student writes the learning reflection instead of (or as well as) a certificate: PROOF SUBMITTED, for a sponsor. */
export async function submitReflection(
  pool: Pool, p: { studentPersonId: string; claimId: string; answers: Partial<Record<string, unknown>> }, now = new Date(), keys: Keys = getKeys(),
): Promise<void> {
  const { answers, problems } = checkReflection(p.answers);
  if (problems.length) throw new ProofError("invalid", `Please answer every question (${REFLECTION_LIMITS.min} to ${REFLECTION_LIMITS.max} characters each)`);
  await withTransaction(pool, async (db) => {
    await openForProof(db, p, "reflection", now, keys);
    const enc = encryptValue(await dataKey(db, p.studentPersonId, keys), p.studentPersonId, REFLECTION_FIELD, JSON.stringify(answers));
    await db.query("INSERT INTO course_reflections (claim_id, student_person_id, answers_enc, submitted_at) VALUES ($1,$2,$3,$4)", [p.claimId, p.studentPersonId, enc, now]);
    await appendAudit(db, { actorPersonId: p.studentPersonId, actorRole: "student", action: "proof.reflection_sent", entityType: "claim", entityId: p.claimId }, keys);
  });
}

/** The claim's reflections, newest first, for the student and the sponsor who reviews them. Unreadable once the student's data is erased. */
export async function listReflections(db: Db, claimId: string, keys: Keys = getKeys()): Promise<{ submittedAt: Date; answers: ReflectionAnswers | null }[]> {
  const { rows } = await db.query<{ student_person_id: string; answers_enc: string; submitted_at: Date }>(
    "SELECT student_person_id, answers_enc, submitted_at FROM course_reflections WHERE claim_id = $1 ORDER BY submitted_at DESC", [claimId],
  );
  const out = [];
  for (const r of rows) {
    let answers: ReflectionAnswers | null = null;
    try {
      answers = JSON.parse(decryptValue(await dataKey(db, r.student_person_id, keys), r.student_person_id, REFLECTION_FIELD, r.answers_enc)) as ReflectionAnswers;
    } catch { answers = null; } // the student's key was destroyed (data erased)
    out.push({ submittedAt: r.submitted_at, answers });
  }
  return out;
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
