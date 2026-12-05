import { createHash } from "node:crypto";
import type { Pool } from "pg";
import type { Db } from "./db-types";
import { appendAudit, logView } from "./audit";
import { decryptBytes, encryptBytes, getKeys } from "./crypto";
import type { Keys } from "./crypto";
import { isEmail, normalizeEmail, normalizeMobile } from "./identity";
import { OTP, StudentAuthError, auditCtx, checkOtp, issueOtp } from "./otp";
import type { Ctx, Deps } from "./otp";
import { getDelivery } from "./delivery";
import { passwordProblems, hashPassword } from "./password";
import { createPerson, dataKey, findPersonByLookup, getField, setField } from "./personal-data";
import { allow } from "./rate-limit";
import { hashToken, newToken } from "./sessions";
import { activateStudent } from "./student-auth";
import { withTransaction } from "./tx";

/**
 * Fallback sign-up (issue #93) for students who do not match the roll list plus second secret:
 * they upload an ID card, marksheet, fee receipt or bonafide certificate and an admin compares it
 * with what they typed. Matched students never come here.
 *
 * Virus scanning and the shared file service arrive with the Phase 2 upload issue; until then the
 * file is checked by type and size only (scan_status stays "not_scanned").
 */
export const FALLBACK = { maxBytes: 5 * 1024 * 1024, maxResubmissions: 3, imageKeepMs: 90 * 24 * 3_600_000, startsPerIpPerHour: 10 } as const;
export const PROOF_TYPES = ["id_card", "marksheet", "fee_receipt", "bonafide"] as const;
export type ProofType = (typeof PROOF_TYPES)[number];

export class FallbackError extends Error {
  constructor(public code: "not_viewable" | "unknown_application" | "not_pending" | "reason_required", message: string) {
    super(message);
    this.name = "FallbackError";
  }
}

/** Real file type from the first bytes, not from the name the browser sent. */
export function detectMime(b: Buffer): "image/jpeg" | "image/png" | "application/pdf" | null {
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (b.length > 5 && b.subarray(0, 5).toString("latin1") === "%PDF-") return "application/pdf";
  return null;
}

export interface FallbackInput {
  studentId: string; name: string; passingYear: number; mobile: string; email?: string; password: string; proofType: string; file: Buffer;
}

function validate(i: FallbackInput): { mobile: string; email: string | null; mime: string } {
  const problems = passwordProblems(i.password);
  const mobile = normalizeMobile(i.mobile);
  const email = i.email ? normalizeEmail(i.email) : null;
  const mime = detectMime(i.file);
  if (!mobile) problems.push("mobile number is not a valid Indian mobile number");
  if (email && !isEmail(email)) problems.push("email is not valid");
  if (!(PROOF_TYPES as readonly string[]).includes(i.proofType)) problems.push("choose a proof type");
  if (!Number.isInteger(i.passingYear) || i.passingYear < 2000 || i.passingYear > 2200) problems.push("passing year is not valid");
  if (!i.name.trim()) problems.push("name is required");
  if (i.file.length === 0 || i.file.length > FALLBACK.maxBytes) problems.push("the file must be between 1 byte and 5 MB");
  else if (!mime) problems.push("the file must be a JPEG, PNG or PDF");
  if (problems.length > 0) throw new StudentAuthError("invalid_input", "Some details are not valid", problems);
  return { mobile: mobile!, email, mime: mime! };
}

async function storeSubmission(
  db: Db, keys: Keys, personId: string, i: FallbackInput, v: { mobile: string; email: string | null; mime: string },
) {
  await setField(db, personId, "applicant_name", i.name.trim(), {}, keys);
  await setField(db, personId, "signup_mobile", v.mobile, {}, keys);
  if (v.email) await setField(db, personId, "signup_email", v.email, {}, keys);
  const dek = await dataKey(db, personId, keys);
  return { enc: encryptBytes(dek, personId, "fallback_image", i.file), sha: createHash("sha256").update(i.file).digest("hex") };
}

export type FallbackStart =
  | { status: "otp_sent"; applicationToken: string }
  | { status: "not_available" } // this student ID already has an account
  | { status: "already_submitted" }
  | { status: "rate_limited" };

/** Step 1: details + proof. The mobile number is confirmed with a code before an admin sees anything. */
export async function fallbackStart(
  pool: Pool, i: FallbackInput, ctx: Ctx = {}, now = new Date(), deps: Deps = { delivery: getDelivery() }, keys: Keys = getKeys(),
): Promise<FallbackStart> {
  const v = validate(i);
  if (!(await allow(pool, `fallback:ip:${ctx.ip ?? "unknown"}`, FALLBACK.startsPerIpPerHour, 3_600_000, now))) return { status: "rate_limited" };
  const hash = await hashPassword(i.password);
  return withTransaction(pool, async (db): Promise<FallbackStart> => {
    let personId = await findPersonByLookup(db, "student_id", i.studentId, keys);
    if (personId) {
      if ((await db.query("SELECT 1 FROM students WHERE person_id = $1", [personId])).rows.length > 0) return { status: "not_available" };
      if ((await db.query("SELECT 1 FROM fallback_applications WHERE person_id = $1", [personId])).rows.length > 0) return { status: "already_submitted" };
    } else {
      personId = await createPerson(db, keys);
      await setField(db, personId, "student_id", i.studentId, { lookup: true }, keys);
    }
    if (!(await allow(db, `otp:person:${personId}`, OTP.sendsPerPersonPerHour, 3_600_000, now))) return { status: "rate_limited" };
    const { enc, sha } = await storeSubmission(db, keys, personId, i, v);
    const token = newToken();
    const app = await db.query<{ id: string }>(
      `INSERT INTO fallback_applications (person_id, token_hash, status, proof_type, passing_year, password_hash, image_enc, image_mime, image_sha256, created_at, updated_at)
       VALUES ($1,$2,'otp_pending',$3,$4,$5,$6,$7,$8,$9,$9) RETURNING id`,
      [personId, hashToken(token), i.proofType, i.passingYear, hash, enc, v.mime, sha, now],
    );
    await issueOtp(db, deps, keys, personId, "signup", v.mobile, v.email, now);
    await appendAudit(db, { action: "fallback.started", entityType: "fallback_application", entityId: app.rows[0]!.id, ...auditCtx(ctx) }, keys);
    return { status: "otp_sent", applicationToken: token };
  });
}

/** Step 2: the right code puts the application in the admin queue. */
export async function fallbackVerify(
  pool: Pool, p: { applicationToken: string; code: string }, ctx: Ctx = {}, now = new Date(), keys: Keys = getKeys(),
): Promise<{ ok: boolean }> {
  return withTransaction(pool, async (db) => {
    const a = (await db.query<{ id: string; person_id: string }>(
      "SELECT id, person_id FROM fallback_applications WHERE token_hash = $1 AND status = 'otp_pending' FOR UPDATE", [hashToken(p.applicationToken)],
    )).rows[0];
    if (!a || !(await checkOtp(db, keys, a.person_id, "signup", p.code, now))) return { ok: false };
    await db.query("UPDATE fallback_applications SET status = 'pending_review', mobile_verified = true, updated_at = $2 WHERE id = $1", [a.id, now]);
    await appendAudit(db, { action: "fallback.submitted", entityType: "fallback_application", entityId: a.id, ...auditCtx(ctx) }, keys);
    return { ok: true };
  });
}

export interface FallbackStatus { status: string; attemptNo: number; rejectReason: string | null; canResubmit: boolean; resubmissionsLeft: number; message?: string }

export async function fallbackStatus(pool: Pool, p: { applicationToken: string }): Promise<FallbackStatus | null> {
  const a = (await pool.query<{ status: string; attempt_no: number; reject_reason: string | null }>(
    "SELECT status, attempt_no, reject_reason FROM fallback_applications WHERE token_hash = $1", [hashToken(p.applicationToken)],
  )).rows[0];
  if (!a) return null;
  const left = Math.max(0, 1 + FALLBACK.maxResubmissions - a.attempt_no);
  return {
    status: a.status, attemptNo: a.attempt_no, rejectReason: a.reject_reason,
    canResubmit: a.status === "rejected" && left > 0, resubmissionsLeft: left,
    ...(a.status === "rejected" && left === 0 ? { message: "You have used all your resubmissions. Please contact the fund." } : {}),
  };
}

export type Resubmit = { status: "otp_sent" } | { status: "pending_review" } | { status: "limit_reached"; message: string } | { status: "not_rejected" } | { status: "unknown" };

/** After a rejection: fix the details or the file and send again. At most 3 resubmissions. */
export async function fallbackResubmit(
  pool: Pool, p: { applicationToken: string } & Omit<FallbackInput, "studentId">, ctx: Ctx = {}, now = new Date(), deps: Deps = { delivery: getDelivery() }, keys: Keys = getKeys(),
): Promise<Resubmit> {
  const v = validate({ ...p, studentId: "-" });
  const hash = await hashPassword(p.password);
  return withTransaction(pool, async (db): Promise<Resubmit> => {
    const a = (await db.query<{ id: string; person_id: string; status: string; attempt_no: number }>(
      "SELECT id, person_id, status, attempt_no FROM fallback_applications WHERE token_hash = $1 FOR UPDATE", [hashToken(p.applicationToken)],
    )).rows[0];
    if (!a) return { status: "unknown" };
    if (a.status !== "rejected") return { status: "not_rejected" };
    if (a.attempt_no >= 1 + FALLBACK.maxResubmissions) return { status: "limit_reached", message: "You have used all your resubmissions. Please contact the fund." };

    const oldMobile = await getField(db, a.person_id, "signup_mobile", keys);
    const { enc, sha } = await storeSubmission(db, keys, a.person_id, { ...p, studentId: "-" }, v);
    const sameMobile = oldMobile === v.mobile; // already confirmed with a code
    await db.query(
      `UPDATE fallback_applications SET status = $2, attempt_no = attempt_no + 1, proof_type = $3, passing_year = $4, password_hash = $5,
         image_enc = $6, image_mime = $7, image_sha256 = $8, mobile_verified = $9, reject_reason = NULL, decided_by = NULL, decided_at = NULL,
         image_delete_after = NULL, updated_at = $10 WHERE id = $1`,
      [a.id, sameMobile ? "pending_review" : "otp_pending", p.proofType, p.passingYear, hash, enc, v.mime, sha, sameMobile, now],
    );
    if (!sameMobile) await issueOtp(db, deps, keys, a.person_id, "signup", v.mobile, v.email, now);
    await appendAudit(db, { action: "fallback.resubmitted", entityType: "fallback_application", entityId: a.id, reason: `attempt ${a.attempt_no + 1}`, ...auditCtx(ctx) }, keys);
    return { status: sameMobile ? "pending_review" : "otp_sent" };
  });
}

export interface QueueItem {
  id: string; attemptNo: number; proofType: string; submittedAt: Date;
  entered: { studentId: string | null; name: string | null; passingYear: number };
  rollList: { onList: boolean; name: string | null; passingYear: number | null };
}

/** Admin queue: what the student typed next to what the roll list says (when the ID is on it). */
export async function fallbackQueue(pool: Pool, keys: Keys = getKeys()): Promise<QueueItem[]> {
  const { rows } = await pool.query<{ id: string; person_id: string; attempt_no: number; proof_type: string; passing_year: number; updated_at: Date; roll_year: number | null }>(
    `SELECT a.id, a.person_id, a.attempt_no, a.proof_type, a.passing_year, a.updated_at, r.passing_year AS roll_year
       FROM fallback_applications a LEFT JOIN roll_list_entries r USING (person_id)
      WHERE a.status = 'pending_review' ORDER BY a.updated_at`,
  );
  const out: QueueItem[] = [];
  for (const r of rows) {
    out.push({
      id: r.id, attemptNo: r.attempt_no, proofType: r.proof_type, submittedAt: r.updated_at,
      entered: { studentId: await getField(pool, r.person_id, "student_id", keys), name: await getField(pool, r.person_id, "applicant_name", keys), passingYear: r.passing_year },
      rollList: { onList: r.roll_year !== null, name: r.roll_year !== null ? await getField(pool, r.person_id, "name", keys) : null, passingYear: r.roll_year },
    });
  }
  return out;
}

/** The proof image, only while the application is waiting for review. Every view is audited. */
export async function fallbackImage(
  pool: Pool, p: { applicationId: string; adminId: string }, ctx: Ctx = {}, keys: Keys = getKeys(),
): Promise<{ bytes: Buffer; mime: string }> {
  return withTransaction(pool, async (db) => {
    const a = (await db.query<{ person_id: string; status: string; image_enc: Buffer | null; image_mime: string | null }>(
      "SELECT person_id, status, image_enc, image_mime FROM fallback_applications WHERE id = $1", [p.applicationId],
    )).rows[0];
    if (!a) throw new FallbackError("unknown_application", "Unknown application");
    if (a.status !== "pending_review" || !a.image_enc || !a.image_mime) throw new FallbackError("not_viewable", "The image can only be viewed while the application is waiting for review");
    await logView(db, { actorPersonId: p.adminId, actorRole: "admin", entityType: "document", entityId: p.applicationId, subjectPersonId: a.person_id, ...(ctx.requestId ? { requestId: ctx.requestId } : {}), ...(ctx.ip ? { ip: ctx.ip } : {}), ...(ctx.device ? { device: ctx.device } : {}) }, keys);
    return { bytes: decryptBytes(await dataKey(db, a.person_id, keys), a.person_id, "fallback_image", a.image_enc), mime: a.image_mime };
  });
}

/** Approve activates the student at once. Reject needs a reason the student will see. */
export async function fallbackDecide(
  pool: Pool, p: { applicationId: string; adminId: string; decision: "approve" | "reject"; reason?: string }, ctx: Ctx = {}, now = new Date(), keys: Keys = getKeys(),
): Promise<void> {
  if (p.decision === "reject" && !p.reason?.trim()) throw new FallbackError("reason_required", "Say why it was rejected so the student can fix it");
  await withTransaction(pool, async (db) => {
    const a = (await db.query<{ id: string; person_id: string; status: string; password_hash: string; passing_year: number }>(
      "SELECT id, person_id, status, password_hash, passing_year FROM fallback_applications WHERE id = $1 FOR UPDATE", [p.applicationId],
    )).rows[0];
    if (!a) throw new FallbackError("unknown_application", "Unknown application");
    if (a.status !== "pending_review") throw new FallbackError("not_pending", "This application is not waiting for review");
    const deleteAfter = new Date(now.getTime() + FALLBACK.imageKeepMs);

    if (p.decision === "approve") {
      // On the roll list: the list's passing year wins. Not on the list: the year the admin has checked against the card.
      const roll = (await db.query<{ passing_year: number }>("SELECT passing_year FROM roll_list_entries WHERE person_id = $1", [a.person_id])).rows[0];
      if (!roll) await setField(db, a.person_id, "name", (await getField(db, a.person_id, "applicant_name", keys)) ?? "", {}, keys);
      await activateStudent(db, keys, { personId: a.person_id, passingYear: roll?.passing_year ?? a.passing_year, source: "fallback", passwordHash: a.password_hash, now });
    }
    await db.query(
      "UPDATE fallback_applications SET status = $2, reject_reason = $3, decided_by = $4, decided_at = $5, image_delete_after = $6, updated_at = $5 WHERE id = $1",
      [a.id, p.decision === "approve" ? "approved" : "rejected", p.decision === "reject" ? p.reason!.trim().slice(0, 500) : null, p.adminId, now, deleteAfter],
    );
    await appendAudit(db, { actorPersonId: p.adminId, actorRole: "admin", action: `fallback.${p.decision}`, entityType: "fallback_application", entityId: a.id, reason: p.reason ?? null, ...auditCtx(ctx) }, keys);
  });
}

/** Deletes proof images 90 days after the decision. Run daily (the scheduled-jobs issue wires it in). */
export async function purgeExpiredProofs(pool: Pool, now = new Date(), keys: Keys = getKeys()): Promise<number> {
  return withTransaction(pool, async (db) => {
    const r = await db.query("UPDATE fallback_applications SET image_enc = NULL, image_delete_after = NULL WHERE image_enc IS NOT NULL AND image_delete_after IS NOT NULL AND image_delete_after <= $1 RETURNING id", [now]);
    if (r.rows.length > 0) await appendAudit(db, { action: "fallback.images_purged", entityType: "fallback_application", entityId: "batch", reason: `${r.rows.length} images`, }, keys);
    return r.rows.length;
  });
}
