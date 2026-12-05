import { PROOF_TYPES } from "./domain";
import type { ProofType } from "./domain";
import type { Pool } from "pg";
import type { Db } from "./db-types";
import { appendAudit, logView } from "./audit";
import { decryptBytes, encryptBytes, getKeys } from "./crypto";
import type { Keys } from "./crypto";
import { FileError, detectMime, fileProblem, sha256Hex } from "./file-check";
import { isEmail, normalizeEmail, normalizeMobile } from "./identity";
import { StudentAuthError, auditCtx, checkOtp, issueOtp } from "./otp";
import type { Ctx, Deps } from "./otp";
import { getDelivery } from "./delivery";
import { passwordProblems, hashPassword } from "./password";
import { createPerson, dataKey, findPersonByLookup, getField, setField } from "./personal-data";
import { allowRate, ipSubject } from "./rate-limit";
import { hashToken, newToken } from "./sessions";
import { activateStudent } from "./student-auth";
import { DAY_MS } from "./time";
import { withTransaction } from "./tx";
import { getScanner, screenFile } from "./virus-scan";
import type { Scanner } from "./virus-scan";

/**
 * Fallback sign-up (issue #93) for students who do not match the roll list plus second secret:
 * they upload an ID card, marksheet, fee receipt or bonafide certificate and an admin compares it
 * with what they typed. Matched students never come here.
 *
 * The file is checked and virus-scanned like every other upload (file-check.ts, virus-scan.ts). If the scanner is down
 * it waits in quarantine (scan_status "pending") and the admin cannot open it until a later scan passes.
 */
export const FALLBACK = { maxResubmissions: 3, imageKeepMs: 90 * DAY_MS } as const;
export { PROOF_TYPES };
export type { ProofType };

export class FallbackError extends Error {
  constructor(public code: "not_viewable" | "unknown_application" | "not_pending" | "reason_required", message: string) {
    super(message);
    this.name = "FallbackError";
  }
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
  const bad = fileProblem(i.file);
  if (bad) problems.push(bad);
  if (problems.length > 0) throw new StudentAuthError("invalid_input", "Some details are not valid", problems);
  return { mobile: mobile!, email, mime: mime! };
}

/** Scans the file BEFORE any database transaction is open. Infected: refused. Scanner down: kept in quarantine. */
async function scanProof(deps: Deps, file: Buffer): Promise<"clean" | "pending"> {
  try { return await screenFile(deps.scanner ?? getScanner(), file); }
  catch (e) {
    if (e instanceof FileError) throw new StudentAuthError("invalid_input", "That file could not be accepted", [e.message]);
    throw e;
  }
}

async function storeSubmission(
  db: Db, keys: Keys, personId: string, i: FallbackInput, v: { mobile: string; email: string | null; mime: string },
) {
  await setField(db, personId, "applicant_name", i.name.trim(), {}, keys);
  await setField(db, personId, "signup_mobile", v.mobile, {}, keys);
  if (v.email) await setField(db, personId, "signup_email", v.email, {}, keys);
  const dek = await dataKey(db, personId, keys);
  return { enc: encryptBytes(dek, personId, "fallback_image", i.file), sha: sha256Hex(i.file) };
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
  if (!(await allowRate(pool, "fallbackStartPerIp", ipSubject(ctx), now))) return { status: "rate_limited" };
  const scan = await scanProof(deps, i.file);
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
    if (!(await allowRate(db, "otpPerPerson", personId, now))) return { status: "rate_limited" };
    const { enc, sha } = await storeSubmission(db, keys, personId, i, v);
    const token = newToken();
    const app = await db.query<{ id: string }>(
      `INSERT INTO fallback_applications (person_id, token_hash, status, proof_type, passing_year, password_hash, image_enc, image_mime, image_sha256, scan_status, created_at, updated_at)
       VALUES ($1,$2,'otp_pending',$3,$4,$5,$6,$7,$8,$9,$10,$10) RETURNING id`,
      [personId, hashToken(token), i.proofType, i.passingYear, hash, enc, v.mime, sha, scan, now],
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
  const scan = await scanProof(deps, p.file);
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
         image_enc = $6, image_mime = $7, image_sha256 = $8, mobile_verified = $9, scan_status = $11, reject_reason = NULL, decided_by = NULL, decided_at = NULL,
         image_delete_after = NULL, updated_at = $10 WHERE id = $1`,
      [a.id, sameMobile ? "pending_review" : "otp_pending", p.proofType, p.passingYear, hash, enc, v.mime, sha, sameMobile, now, scan],
    );
    if (!sameMobile) await issueOtp(db, deps, keys, a.person_id, "signup", v.mobile, v.email, now);
    await appendAudit(db, { action: "fallback.resubmitted", entityType: "fallback_application", entityId: a.id, reason: `attempt ${a.attempt_no + 1}`, ...auditCtx(ctx) }, keys);
    return { status: sameMobile ? "pending_review" : "otp_sent" };
  });
}

export interface QueueItem {
  id: string; attemptNo: number; proofType: string; submittedAt: Date;
  entered: { studentId: string | null; name: string | null; passingYear: number };
  /** "pending" means the file is still being checked and cannot be opened yet. */
  scanStatus: "pending" | "clean";
  rollList: { onList: boolean; name: string | null; passingYear: number | null };
}

/** Admin queue: what the student typed next to what the roll list says (when the ID is on it). */
export async function fallbackQueue(pool: Pool, keys: Keys = getKeys()): Promise<QueueItem[]> {
  const { rows } = await pool.query<{ id: string; person_id: string; attempt_no: number; proof_type: string; passing_year: number; updated_at: Date; roll_year: number | null; scan_status: "pending" | "clean" }>(
    `SELECT a.id, a.person_id, a.attempt_no, a.proof_type, a.passing_year, a.updated_at, a.scan_status, r.passing_year AS roll_year
       FROM fallback_applications a LEFT JOIN roll_list_entries r USING (person_id)
      WHERE a.status = 'pending_review' AND a.scan_status <> 'infected' ORDER BY a.updated_at`,
  );
  const out: QueueItem[] = [];
  for (const r of rows) {
    out.push({
      id: r.id, attemptNo: r.attempt_no, proofType: r.proof_type, submittedAt: r.updated_at, scanStatus: r.scan_status,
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
    const a = (await db.query<{ person_id: string; status: string; image_enc: Buffer | null; image_mime: string | null; scan_status: string }>(
      "SELECT person_id, status, image_enc, image_mime, scan_status FROM fallback_applications WHERE id = $1", [p.applicationId],
    )).rows[0];
    if (!a) throw new FallbackError("unknown_application", "Unknown application");
    if (a.status !== "pending_review" || !a.image_enc || !a.image_mime) throw new FallbackError("not_viewable", "The image can only be viewed while the application is waiting for review");
    if (a.scan_status !== "clean") throw new FileError("not_scanned", "This file is still being checked. Try again in a few minutes.", 409);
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
    const a = (await db.query<{ id: string; person_id: string; status: string; password_hash: string; passing_year: number; scan_status: string }>(
      "SELECT id, person_id, status, password_hash, passing_year, scan_status FROM fallback_applications WHERE id = $1 FOR UPDATE", [p.applicationId],
    )).rows[0];
    if (!a) throw new FallbackError("unknown_application", "Unknown application");
    if (a.status !== "pending_review") throw new FallbackError("not_pending", "This application is not waiting for review");
    const deleteAfter = new Date(now.getTime() + FALLBACK.imageKeepMs);

    if (p.decision === "approve") {
      // Nobody approves a picture that could not be opened yet (the virus check has not passed).
      if (a.scan_status !== "clean") throw new FileError("not_scanned", "This file is still being checked. Try again in a few minutes.", 409);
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

/**
 * Scans proof pictures that were accepted while the scanner was down. Clean: the admin can open it. Infected: the
 * picture is wiped and the application is rejected with a reason, so the student can send a clean copy.
 */
export async function rescanPendingProofs(pool: Pool, deps: { scanner?: Scanner } = {}, now = new Date(), keys: Keys = getKeys(), limit = 50): Promise<{ clean: number; infected: number; stillPending: number }> {
  const scanner = deps.scanner ?? getScanner();
  const out = { clean: 0, infected: 0, stillPending: 0 };
  const { rows } = await pool.query<{ id: string; person_id: string; image_enc: Buffer }>(
    "SELECT id, person_id, image_enc FROM fallback_applications WHERE scan_status = 'pending' AND image_enc IS NOT NULL AND status IN ('otp_pending', 'pending_review') ORDER BY updated_at LIMIT $1", [limit]);
  for (const [index, r] of rows.entries()) {
    let bytes: Buffer;
    try { bytes = decryptBytes(await dataKey(pool, r.person_id, keys), r.person_id, "fallback_image", r.image_enc); }
    catch { out.stillPending++; continue; }
    const res = await scanner.scan(bytes);
    if (res.status === "unavailable") { out.stillPending += rows.length - index; break; }
    await withTransaction(pool, async (db) => {
      if (res.status === "clean") await db.query("UPDATE fallback_applications SET scan_status = 'clean' WHERE id = $1 AND scan_status = 'pending'", [r.id]);
      else await db.query("UPDATE fallback_applications SET scan_status = 'infected', image_enc = NULL, status = 'rejected', reject_reason = $2, decided_at = $3, updated_at = $3 WHERE id = $1 AND scan_status = 'pending'", [r.id, "The file was blocked by the virus check. Please send a clean copy.", now]);
      await appendAudit(db, { action: res.status === "clean" ? "fallback.scan_passed" : "fallback.scan_infected", entityType: "fallback_application", entityId: r.id }, keys);
    });
    out[res.status]++;
  }
  return out;
}
