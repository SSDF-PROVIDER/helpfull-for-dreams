import { PROOF_TYPES } from "./domain";
import type { ProofType } from "./domain";
import type { Pool } from "pg";
import type { Db } from "./db-types";
import { appendAudit, logView } from "./audit";
import { decryptBytes, encryptBytes, getKeys } from "./crypto";
import type { Keys } from "./crypto";
import { FileError, detectMime, fileProblem, sha256Hex } from "./file-check";
import { signupContact } from "./identity";
import { StudentAuthError, auditCtx, checkOtp, issueOtp } from "./otp";
import type { Ctx, Deps } from "./otp";
import { getDelivery } from "./delivery";
import { academicYearEnd } from "./lifecycle";
import { passwordProblems, hashPassword } from "./password";
import { createPerson, dataKey, findPersonByLookup, getField, getFields, setField } from "./personal-data";
import { samePicture } from "./picture-look";
import { allowRate, ipSubject } from "./rate-limit";
import { currentRuleSet } from "./settings";
import { notify, notifyRole } from "./notifications";
import { createSession, hashToken, newToken } from "./sessions";
import { activateStudent } from "./student-auth";
import { DAY_MS } from "./time";
import { withTransaction } from "./tx";
import { BLOCKED_MESSAGE, getScanner, recordInfectedRefusal, rescanEach, screenFile } from "./virus-scan";
import type { RescanCount, Scanner } from "./virus-scan";

/**
 * Sign-up with an ID card (decisions register 8d): there is no college list, so every student uploads a photo of
 * their ID card, which is read and compared first (card-signup.ts), and confirms their email with a code. The right code opens the account at once (`proofSignupVerify`);
 * nobody approves it first. Admins can look at the card afterwards, while it is kept.
 *
 * An admin still decides applications that were already waiting or had been rejected when this changed (issue #93):
 * the review functions below (`fallbackVerify`, `fallbackDecide`, `fallbackResubmit`) are for those.
 *
 * The file is checked and virus-scanned like every other upload (file-check.ts, virus-scan.ts). If the scanner is down
 * it waits in quarantine (scan_status "pending") and the admin cannot open it until a later scan passes.
 */
export const FALLBACK = { maxResubmissions: 3, imageKeepMs: 90 * DAY_MS, imageKeepMaxMs: 365 * DAY_MS, maxYearsAhead: 8 } as const;
export { PROOF_TYPES };
export type { ProofType };

export class FallbackError extends Error {
  constructor(public code: "not_viewable" | "unknown_application" | "not_pending" | "reason_required", message: string) {
    super(message);
    this.name = "FallbackError";
  }
}

export interface FallbackInput {
  studentId: string; name: string; passingYear: number; mobile: string; email: string; password: string; proofType: string; file: Buffer;
}

/** The passing years a sign-up accepts, as a range of whole years. */
export interface SignupYears { min: number; max: number }
/**
 * From the oldest passing year whose graduates can still claim (one year older would open an account that is already expired: the
 * lifecycle's own rule, `desiredStatus`) to `FALLBACK.maxYearsAhead` calendar years ahead, as before.
 */
export async function signupYears(db: Db, now: Date): Promise<SignupYears> {
  const r = (await currentRuleSet(db)).values;
  const end = academicYearEnd(now, r.academic_year_start_month);
  return { min: end - r.graduate_claim_window_years, max: now.getUTCFullYear() + FALLBACK.maxYearsAhead };
}
/** The problem said when the passing year is outside `signupYears` (the sign-up form names the box from it). */
export const yearProblem = (y: SignupYears): string => `passing year must be from ${y.min} to ${y.max}`;

export function validateSignup(i: FallbackInput, years: SignupYears): { mobile: string; email: string; mime: string } {
  const { mobile, email, problems: contact } = signupContact(i);
  const problems = [...passwordProblems(i.password), ...contact];
  const mime = detectMime(i.file);
  if (!(PROOF_TYPES as readonly string[]).includes(i.proofType)) problems.push("choose a proof type");
  if (!Number.isInteger(i.passingYear) || i.passingYear < years.min || i.passingYear > years.max) problems.push(yearProblem(years));
  if (!i.name.trim()) problems.push("name is required");
  const bad = fileProblem(i.file);
  if (bad) problems.push(bad);
  if (problems.length > 0) throw new StudentAuthError("invalid_input", "Some details are not valid", problems);
  return { mobile, email, mime: mime! };
}

/** Scans the file BEFORE any database transaction is open. Infected: refused. Scanner down: kept in quarantine. */
export async function scanProof(pool: Pool, deps: Deps, file: Buffer, ctx: Ctx, keys: Keys): Promise<"clean" | "pending"> {
  try { return await screenFile(deps.scanner ?? getScanner(), file); }
  catch (e) {
    if (e instanceof FileError) {
      if (e.code === "infected") await recordInfectedRefusal(pool, { source: "fallback", sha256: sha256Hex(file), ctx }, keys);
      throw new StudentAuthError("invalid_input", "That file could not be accepted", [e.message]);
    }
    throw e;
  }
}

async function storeSubmission(
  db: Db, keys: Keys, personId: string, i: FallbackInput, v: { mobile: string; email: string; mime: string },
) {
  await setField(db, personId, "applicant_name", i.name.trim(), {}, keys);
  await setField(db, personId, "signup_mobile", v.mobile, {}, keys);
  await setField(db, personId, "signup_email", v.email, {}, keys);
  const dek = await dataKey(db, personId, keys);
  return { enc: encryptBytes(dek, personId, "fallback_image", i.file), sha: sha256Hex(i.file) };
}

export type FallbackStart =
  | { status: "otp_sent"; applicationToken: string }
  | { status: "not_available" } // this student ID already has an account
  | { status: "already_submitted" }
  | { status: "rate_limited" };

/** Step 1: details + proof. A code goes to the email address; nothing is opened or shown to an admin before it is entered. */
export async function fallbackStart(
  pool: Pool, i: FallbackInput, ctx: Ctx = {}, now = new Date(), deps: Deps = { delivery: getDelivery() }, keys: Keys = getKeys(),
  card: { flags: string[]; look: Buffer | null } = { flags: [], look: null },
): Promise<FallbackStart> {
  const v = validateSignup(i, await signupYears(pool, now));
  if (!(await allowRate(pool, "fallbackStartPerIp", ipSubject(ctx), now))) return { status: "rate_limited" };
  const scan = await scanProof(pool, deps, i.file, ctx, keys);
  const hash = await hashPassword(i.password);
  return withTransaction(pool, async (db): Promise<FallbackStart> => {
    let personId = await findPersonByLookup(db, "student_id", i.studentId, keys);
    let replaces: string | null = null;
    if (personId) {
      if ((await db.query("SELECT 1 FROM students WHERE person_id = $1", [personId])).rows.length > 0) return { status: "not_available" };
      // Never confirmed with a code (a mistyped email, a code that ran out), or stopped by the virus check before that: start again.
      // One an admin has seen is not replaced: it waits for them, or is sent again from its own page.
      const open = (await db.query<{ id: string; restart: boolean }>(
        `SELECT id, (attempt_no = 1 AND NOT mobile_verified AND decided_by IS NULL AND status IN ('otp_pending','rejected')) AS restart
           FROM fallback_applications WHERE person_id = $1 FOR UPDATE`, [personId])).rows;
      if (open.some((a) => !a.restart)) return { status: "already_submitted" };
      replaces = open[0]?.id ?? null;
    } else {
      personId = await createPerson(db, keys);
      await setField(db, personId, "student_id", i.studentId, { lookup: true }, keys);
    }
    if (!(await allowRate(db, "otpPerPerson", personId, now))) return { status: "rate_limited" };
    const { enc, sha } = await storeSubmission(db, keys, personId, i, v);
    const token = newToken();
    const values = [personId, hashToken(token), i.proofType, i.passingYear, hash, enc, v.mime, sha, scan, now, card.flags, card.look];
    const app = replaces
      ? await db.query<{ id: string }>(
        `UPDATE fallback_applications SET token_hash = $2, status = 'otp_pending', proof_type = $3, passing_year = $4, password_hash = $5, image_enc = $6,
           image_mime = $7, image_sha256 = $8, scan_status = $9, reject_reason = NULL, decided_at = NULL, updated_at = $10, card_flags = $11, card_look = $12 WHERE id = $13 AND person_id = $1 RETURNING id`, [...values, replaces])
      : await db.query<{ id: string }>(
        `INSERT INTO fallback_applications (person_id, token_hash, status, proof_type, passing_year, password_hash, image_enc, image_mime, image_sha256, scan_status, created_at, updated_at, card_flags, card_look)
         VALUES ($1,$2,'otp_pending',$3,$4,$5,$6,$7,$8,$9,$10,$10,$11,$12) RETURNING id`, values);
    await issueOtp(db, deps, keys, personId, "signup", v.mobile, v.email, now);
    await appendAudit(db, { action: "fallback.started", entityType: "fallback_application", entityId: app.rows[0]!.id, ...auditCtx(ctx) }, keys);
    return { status: "otp_sent", applicationToken: token };
  });
}

/** Tells the admins an application reached their review queue (plan section 10): once per attempt. */
const tellAdmins = (db: Db, applicationId: string, attempt: number, now: Date) =>
  notifyRole(db, "admin", { template: "admin.signup_proof", dedupeKey: `admin.signup_proof:${applicationId}:${attempt}` }, now);

export type ProofSignup = { ok: false } | { ok: true; joined: false } | { ok: true; joined: true; token: string; personId: string };

/**
 * Step 2 of signing up: the right code opens the account and signs the student in. A card whose virus check has not run
 * yet does not hold the student up: nobody can open it until it passes. An application an admin has already sent back
 * (attempt 2 and later) goes to the admin again instead.
 */
export async function proofSignupVerify(
  pool: Pool, p: { applicationToken: string; code: string }, ctx: Ctx = {}, now = new Date(), keys: Keys = getKeys(),
): Promise<ProofSignup> {
  const joined = await withTransaction(pool, async (db): Promise<ProofSignup | null> => {
    const a = (await db.query<{ id: string; person_id: string; attempt_no: number; password_hash: string; passing_year: number }>(
      "SELECT id, person_id, attempt_no, password_hash, passing_year FROM fallback_applications WHERE token_hash = $1 AND status = 'otp_pending' FOR UPDATE", [hashToken(p.applicationToken)],
    )).rows[0];
    if (!a) return { ok: false };
    if (a.attempt_no > 1) return null;
    if (!(await checkOtp(db, keys, a.person_id, "signup", p.code, now))) return { ok: false };
    await openAccount(db, keys, a, now);
    await db.query(
      "UPDATE fallback_applications SET status = 'approved', mobile_verified = true, decided_at = $2, image_delete_after = $3, updated_at = $2 WHERE id = $1",
      [a.id, now, new Date(now.getTime() + FALLBACK.imageKeepMs)]);
    await markCopies(db, a.id);
    const { token, sessionId } = await createSession(db, a.person_id, ctx, now);
    await appendAudit(db, { actorPersonId: a.person_id, actorRole: "student", action: "student.activated", entityType: "student", entityId: a.person_id, reason: `ID card sign-up, session ${sessionId}`, ...auditCtx(ctx) }, keys);
    return { ok: true, joined: true, token, personId: a.person_id };
  });
  if (joined) return joined;
  return (await fallbackVerify(pool, p, ctx, now, keys)).ok ? { ok: true, joined: false } : { ok: false };
}

/** Makes the applicant an active student. On a roll list: the list's name and passing year win. Otherwise: what they typed. */
async function openAccount(db: Db, keys: Keys, a: { person_id: string; password_hash: string; passing_year: number }, now: Date): Promise<void> {
  const roll = (await db.query<{ passing_year: number }>("SELECT passing_year FROM roll_list_entries WHERE person_id = $1", [a.person_id])).rows[0];
  if (!roll) await setField(db, a.person_id, "name", (await getField(db, a.person_id, "applicant_name", keys)) ?? "", {}, keys);
  await activateStudent(db, keys, { personId: a.person_id, passingYear: roll?.passing_year ?? a.passing_year, source: "fallback", passwordHash: a.password_hash, now });
}

/** For applications an admin decides: the right code puts them in the admin queue. */
export async function fallbackVerify(
  pool: Pool, p: { applicationToken: string; code: string }, ctx: Ctx = {}, now = new Date(), keys: Keys = getKeys(),
): Promise<{ ok: boolean }> {
  return withTransaction(pool, async (db) => {
    const a = (await db.query<{ id: string; person_id: string; attempt_no: number }>(
      "SELECT id, person_id, attempt_no FROM fallback_applications WHERE token_hash = $1 AND status = 'otp_pending' FOR UPDATE", [hashToken(p.applicationToken)],
    )).rows[0];
    if (!a || !(await checkOtp(db, keys, a.person_id, "signup", p.code, now))) return { ok: false };
    await db.query("UPDATE fallback_applications SET status = 'pending_review', mobile_verified = true, updated_at = $2 WHERE id = $1", [a.id, now]);
    await tellAdmins(db, a.id, a.attempt_no, now);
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
interface ResubmitRow { id: string; person_id: string; status: string; attempt_no: number; mobile_verified: boolean }
/** Why an application cannot be resubmitted (null when it can). */
function resubmitBlock(a: ResubmitRow | undefined): Resubmit | null {
  if (!a) return { status: "unknown" };
  if (a.status !== "rejected") return { status: "not_rejected" };
  if (a.attempt_no >= 1 + FALLBACK.maxResubmissions) return { status: "limit_reached", message: "You have used all your resubmissions. Please contact the fund." };
  return null;
}

export async function fallbackResubmit(
  pool: Pool, p: { applicationToken: string } & Omit<FallbackInput, "studentId">, ctx: Ctx = {}, now = new Date(), deps: Deps = { delivery: getDelivery() }, keys: Keys = getKeys(),
): Promise<Resubmit> {
  const v = validateSignup({ ...p, studentId: "-" }, await signupYears(pool, now));
  // Before spending a virus scan and a password hash on the upload, make sure the token is real and the application may be resubmitted.
  const tokenHash = hashToken(p.applicationToken);
  const early = (await pool.query<ResubmitRow>("SELECT id, person_id, status, attempt_no, mobile_verified FROM fallback_applications WHERE token_hash = $1", [tokenHash])).rows[0];
  const blocked = resubmitBlock(early);
  if (blocked) return blocked;
  const scan = await scanProof(pool, deps, p.file, ctx, keys);
  const hash = await hashPassword(p.password);
  return withTransaction(pool, async (db): Promise<Resubmit> => {
    const a = (await db.query<ResubmitRow>("SELECT id, person_id, status, attempt_no, mobile_verified FROM fallback_applications WHERE token_hash = $1 FOR UPDATE", [tokenHash])).rows[0];
    const stillBlocked = resubmitBlock(a); // checked again under the lock: it may have changed while the file was scanned
    if (stillBlocked) return stillBlocked;
    if (!a) return { status: "unknown" };

    const old = await getFields(db, a.person_id, ["signup_mobile", "signup_email"], keys);
    const { enc, sha } = await storeSubmission(db, keys, a.person_id, { ...p, studentId: "-" }, v);
    // Only contact details that were really confirmed with a code can skip the code. The code goes by email (decisions
    // register 8c), so a new email needs a new code, and so does a new mobile.
    const sameMobile = a.mobile_verified && old.signup_mobile === v.mobile && old.signup_email === v.email;
    await db.query(
      `UPDATE fallback_applications SET status = $2, attempt_no = attempt_no + 1, proof_type = $3, passing_year = $4, password_hash = $5,
         image_enc = $6, image_mime = $7, image_sha256 = $8, mobile_verified = $9, scan_status = $11, reject_reason = NULL, decided_by = NULL, decided_at = NULL,
         image_delete_after = NULL, updated_at = $10 WHERE id = $1`,
      [a.id, sameMobile ? "pending_review" : "otp_pending", p.proofType, p.passingYear, hash, enc, v.mime, sha, sameMobile, now, scan],
    );
    if (sameMobile) await tellAdmins(db, a.id, a.attempt_no + 1, now);
    else await issueOtp(db, deps, keys, a.person_id, "signup", v.mobile, v.email, now);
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
       JOIN person_keys pk ON pk.person_id = a.person_id AND pk.wrapped_key IS NOT NULL  -- an erased applicant's proof can no longer be read or reviewed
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

export interface JoinedItem { id: string; studentId: string | null; name: string | null; passingYear: number; joinedAt: Date; scanStatus: "pending" | "clean"; warnings: CardWarning[] }

/** Students who joined with an ID card nobody has approved, newest first, while the card is still kept. */
export async function joinedWithCard(pool: Pool, limit = 50, keys: Keys = getKeys()): Promise<JoinedItem[]> {
  const { rows } = await pool.query<{ id: string; person_id: string; passing_year: number; decided_at: Date; scan_status: "pending" | "clean" }>(
    `SELECT a.id, a.person_id, s.passing_year, a.decided_at, a.scan_status FROM fallback_applications a
       JOIN students s ON s.person_id = a.person_id
       JOIN person_keys pk ON pk.person_id = a.person_id AND pk.wrapped_key IS NOT NULL
      WHERE a.status = 'approved' AND a.decided_by IS NULL AND a.image_enc IS NOT NULL ORDER BY a.decided_at DESC LIMIT $1`, [limit]);
  return Promise.all(rows.map(async (r) => {
    const f = await getFields(pool, r.person_id, ["student_id", "name"], keys);
    return { id: r.id, studentId: f.student_id ?? null, name: f.name ?? null, passingYear: r.passing_year, joinedAt: r.decided_at, scanStatus: r.scan_status, warnings: (await cardOf(pool, r.person_id))?.warnings ?? [] };
  }));
}

/** The proof image: while the application waits for review, or, for a student who joined without one, while it is kept. Every view is audited. */
export async function fallbackImage(
  pool: Pool, p: { applicationId: string; adminId: string }, ctx: Ctx = {}, keys: Keys = getKeys(),
): Promise<{ bytes: Buffer; mime: string }> {
  return withTransaction(pool, async (db) => {
    const a = (await db.query<{ person_id: string; status: string; image_enc: Buffer | null; image_mime: string | null; scan_status: string; decided_by: string | null }>(
      "SELECT person_id, status, image_enc, image_mime, scan_status, decided_by FROM fallback_applications WHERE id = $1", [p.applicationId],
    )).rows[0];
    if (!a) throw new FallbackError("unknown_application", "Unknown application");
    const viewable = a.status === "pending_review" || (a.status === "approved" && a.decided_by === null);
    if (!viewable || !a.image_enc || !a.image_mime) throw new FallbackError("not_viewable", "The image can no longer be viewed");
    if (a.scan_status !== "clean") throw new FileError("not_scanned", "This file is still being checked. Try again in a few minutes.", 409);
    await logView(db, { actorPersonId: p.adminId, actorRole: "admin", entityType: "document", entityId: p.applicationId, subjectPersonId: a.person_id, ...(ctx.requestId ? { requestId: ctx.requestId } : {}), ...(ctx.ip ? { ip: ctx.ip } : {}), ...(ctx.device ? { device: ctx.device } : {}) }, keys);
    return { bytes: decryptBytes(await dataKey(db, a.person_id, keys), a.person_id, "fallback_image", a.image_enc), mime: a.image_mime };
  });
}

/** Signs of editing (CARD_FLAGS in id-card.ts), or the same picture on another account. */
export type CardWarning = "typed_id" | "typed_name" | "typed_year" | "printed_roll" | "roll_batch" | "roll_course" | "editor" | "same_picture";
export interface CardOnFile { applicationId: string; status: "clean" | "pending" | "gone"; warnings: CardWarning[] }

/** The card a student joined with, for staff who check it. Null when they joined without one. */
export async function cardOf(db: Db, personId: string): Promise<CardOnFile | null> {
  const a = (await db.query<{ id: string; scan_status: string; kept: boolean; card_flags: CardWarning[] }>(
    "SELECT id, scan_status, image_enc IS NOT NULL AS kept, card_flags FROM fallback_applications WHERE person_id = $1 AND status = 'approved' LIMIT 1", [personId])).rows[0];
  return a ? { applicationId: a.id, status: !a.kept ? "gone" : a.scan_status === "clean" ? "clean" : "pending", warnings: a.card_flags } : null;
}

/** Marks this card, and every other student's card that is the same picture or nearly so. The other student may be the real one, so both are looked at. */
async function markCopies(db: Db, applicationId: string): Promise<void> {
  const me = (await db.query<{ person_id: string; image_sha256: string | null; card_look: Buffer | null }>("SELECT person_id, image_sha256, card_look FROM fallback_applications WHERE id = $1", [applicationId])).rows[0]!;
  const others = (await db.query<{ id: string; image_sha256: string | null; card_look: Buffer | null }>("SELECT id, image_sha256, card_look FROM fallback_applications WHERE status = 'approved' AND person_id <> $1", [me.person_id])).rows;
  const copies = others.filter((o) => (me.image_sha256 !== null && o.image_sha256 === me.image_sha256) || (me.card_look && o.card_look && samePicture(me.card_look, o.card_look))).map((o) => o.id);
  if (copies.length > 0) await db.query("UPDATE fallback_applications SET card_flags = array_append(card_flags, 'same_picture') WHERE id = ANY($1) AND NOT 'same_picture' = ANY(card_flags)", [[applicationId, ...copies]]);
}

export interface SignupRecord { passingYear: number; joinedAt: Date; card: { mime: string; scanStatus: "pending" | "clean" } | null }

/** What a student signed up with, for their own profile. No card once it has been deleted, or when they joined from a list. */
export async function signupRecord(db: Db, personId: string): Promise<SignupRecord | null> {
  const r = (await db.query<{ passing_year: number; activated_at: Date; image_mime: string | null; scan_status: "pending" | "clean" }>(
    `SELECT s.passing_year, s.activated_at, a.image_mime, a.scan_status FROM students s
       LEFT JOIN fallback_applications a ON a.person_id = s.person_id AND a.status = 'approved' AND a.image_enc IS NOT NULL
      WHERE s.person_id = $1`, [personId])).rows[0];
  if (!r) return null;
  return { passingYear: r.passing_year, joinedAt: r.activated_at, card: r.image_mime ? { mime: r.image_mime, scanStatus: r.scan_status } : null };
}

/** The student's own ID card, while it is kept. */
export async function ownCard(db: Db, personId: string, keys: Keys = getKeys()): Promise<{ bytes: Buffer; mime: string } | null> {
  const a = (await db.query<{ image_enc: Buffer; image_mime: string; scan_status: string }>(
    "SELECT image_enc, image_mime, scan_status FROM fallback_applications WHERE person_id = $1 AND status = 'approved' AND image_enc IS NOT NULL", [personId])).rows[0];
  if (!a) return null;
  if (a.scan_status !== "clean") throw new FileError("not_scanned", "This file is still being checked. Try again in a few minutes.", 409);
  return { bytes: decryptBytes(await dataKey(db, personId, keys), personId, "fallback_image", a.image_enc), mime: a.image_mime };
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
      await openAccount(db, keys, a, now);
      // They waited for a person, so they are told (by email: activation made their contact details the real ones).
      await notify(db, { personId: a.person_id, template: "account.activated", dedupeKey: `account.activated:${a.person_id}` }, now);
    }
    await db.query(
      "UPDATE fallback_applications SET status = $2, reject_reason = $3, decided_by = $4, decided_at = $5, image_delete_after = $6, updated_at = $5 WHERE id = $1",
      [a.id, p.decision === "approve" ? "approved" : "rejected", p.decision === "reject" ? p.reason!.trim().slice(0, 500) : null, p.adminId, now, deleteAfter],
    );
    await appendAudit(db, { actorPersonId: p.adminId, actorRole: "admin", action: `fallback.${p.decision}`, entityType: "fallback_application", entityId: a.id, reason: p.reason ?? null, ...auditCtx(ctx) }, keys);
  });
}

/**
 * Deletes proof images 90 days after the decision. Run daily. The card of a student who joined waits for their first bank
 * check, where a sponsor compares the two, but never longer than a year.
 */
export async function purgeExpiredProofs(pool: Pool, now = new Date(), keys: Keys = getKeys()): Promise<number> {
  return withTransaction(pool, async (db) => {
    const r = await db.query(
      `UPDATE fallback_applications SET image_enc = NULL, image_delete_after = NULL WHERE image_enc IS NOT NULL AND image_delete_after IS NOT NULL AND image_delete_after <= $1
        AND (status <> 'approved' OR decided_at <= $2 OR EXISTS (SELECT 1 FROM bank_account_versions b WHERE b.student_person_id = fallback_applications.person_id AND b.status IN ('verified', 'superseded')))
      RETURNING id`, [now, new Date(now.getTime() - FALLBACK.imageKeepMaxMs)]);
    if (r.rows.length > 0) await appendAudit(db, { action: "fallback.images_purged", entityType: "fallback_application", entityId: "batch", reason: `${r.rows.length} images`, }, keys);
    return r.rows.length;
  });
}

/**
 * Scans proof pictures that were accepted while the scanner was down. Clean: the admin can open it. Infected: the
 * picture is wiped and the application is rejected with a reason, so the student can send a clean copy. A student who has
 * already joined keeps the account: only the picture goes.
 */
export async function rescanPendingProofs(pool: Pool, deps: { scanner?: Scanner } = {}, now = new Date(), keys: Keys = getKeys(), limit = 50): Promise<RescanCount> {
  // Erased applicants (their key is gone) are left out: their pictures can never be read, and would fill the batch every time.
  const { rows } = await pool.query<{ id: string; person_id: string; image_enc: Buffer; image_sha256: string }>(
    `SELECT a.id, a.person_id, a.image_enc, a.image_sha256 FROM fallback_applications a
       JOIN person_keys pk ON pk.person_id = a.person_id AND pk.wrapped_key IS NOT NULL
      WHERE a.scan_status = 'pending' AND a.image_enc IS NOT NULL AND a.status IN ('otp_pending', 'pending_review', 'approved') ORDER BY a.updated_at LIMIT $1`, [limit]);
  return rescanEach(rows, deps.scanner ?? getScanner(),
    async (r) => decryptBytes(await dataKey(pool, r.person_id, keys), r.person_id, "fallback_image", r.image_enc),
    (r, result) => withTransaction(pool, async (db) => {
      const clean = result === "clean";
      const done = await db.query(
        // Only the picture that was scanned: if the student sent a new one meanwhile, its fingerprint differs and nothing is touched.
        clean ? "UPDATE fallback_applications SET scan_status = 'clean' WHERE id = $1 AND scan_status = 'pending' AND image_sha256 = $2"
              : "UPDATE fallback_applications SET scan_status = 'infected', image_enc = NULL, status = CASE WHEN status = 'approved' THEN status ELSE 'rejected' END, reject_reason = $3, decided_at = COALESCE(decided_at, $4), updated_at = $4 WHERE id = $1 AND scan_status = 'pending' AND image_sha256 = $2",
        clean ? [r.id, r.image_sha256] : [r.id, r.image_sha256, BLOCKED_MESSAGE, now]);
      if (done.rowCount) await appendAudit(db, { action: clean ? "fallback.scan_passed" : "fallback.scan_infected", entityType: "fallback_application", entityId: r.id }, keys);
    }));
}
