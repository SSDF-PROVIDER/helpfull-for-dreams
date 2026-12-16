import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { appendAudit, logView } from "./audit";
import { COOLING_OFF_MS } from "./contact";
import { decryptValue, encryptValue, getKeys } from "./crypto";
import type { Keys } from "./crypto";
import type { Db } from "./db-types";
import { getDelivery } from "./delivery";
import { uploadDocument } from "./documents";
import { DomainError } from "./domain-error";
import { parseEnv } from "./env";
import { cardOf, ownCard } from "./fallback";
import type { CardOnFile } from "./fallback";
import { holderDiffers } from "./identity";
import { notify as notifyInApp } from "./notifications";
import { auditCtx, checkOtp, issueOtp, notify } from "./otp";
import type { Ctx, Deps } from "./otp";
import { dataKey, getFields } from "./personal-data";
import { allowRate } from "./rate-limit";
import { hashToken, newToken } from "./sessions";
import { withTransaction } from "./tx";

/**
 * Student bank details and sponsor verification (issue #60, plan v0 section 6).
 *
 * - The student enters holder name, account number, IFSC, an optional UPI id and a photo of the passbook page or a
 *   cancelled cheque. Every entry is a new version; nothing is overwritten.
 * - A sponsor looks at the photo and the student's ID card, adds the account as a beneficiary in net banking, and ticks
 *   "name matches". This is where a fake ID card is stopped (decision 8f): when the holder is not the student, or the card
 *   shows signs of editing, the sponsor must write why it is accepted. A mismatch goes to manual review. Only a verified version can be paid.
 * - A CHANGE is treated like a mobile change (risk #23, SIM swap then bank change): a code to the student's
 *   registered contacts, a new photo, a sponsor check, 48 hours of cooling-off, and an alert to the old mobile and
 *   email with "Not you? Report" (the contact-change mechanism, field "bank"). While a change is in progress no
 *   payment is made to either account.
 * - A payment stores the version it was paid to (payeeFor), so later changes never alter what was paid where.
 */
export class BankError extends DomainError {
  constructor(code: "invalid" | "not_found" | "in_progress" | "no_change_pending" | "wrong_code" | "rate_limited" | "not_checkable" | "same_person" | "removed", message: string, problems: string[] = []) {
    super(code, message, { invalid: 400, not_found: 404, in_progress: 409, no_change_pending: 409, wrong_code: 400, rate_limited: 429, not_checkable: 409, same_person: 403, removed: 410 }[code], problems.length ? { problems } : {});
  }
}

export interface BankInput { holderName: string; accountNumber: string; ifsc: string; upiId?: string | null }

const clean = (b: BankInput) => ({
  holderName: b.holderName?.trim().replace(/\s+/g, " ") ?? "",
  accountNumber: b.accountNumber?.replace(/[\s-]/g, "") ?? "",
  ifsc: b.ifsc?.trim().toUpperCase() ?? "",
  upiId: b.upiId?.trim() || null,
});

export function bankProblems(b: BankInput): string[] {
  const c = clean(b);
  const problems: string[] = [];
  if (c.holderName.length < 2 || c.holderName.length > 100) problems.push("account holder name: 2 to 100 characters, as printed in the passbook");
  if (!/^[0-9]{9,18}$/.test(c.accountNumber)) problems.push("account number: 9 to 18 digits");
  if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(c.ifsc)) problems.push("IFSC: 11 characters like SBIN0001234 (the fifth is zero)");
  if (c.upiId && !/^[A-Za-z0-9._-]{2,256}@[A-Za-z]{2,64}$/.test(c.upiId)) problems.push("UPI id: like name@bank");
  return problems;
}

type VersionStatus = "otp_pending" | "pending_check" | "review" | "verified" | "rejected" | "cancelled" | "superseded";
interface Row {
  id: string; student_person_id: string; version: number; holder_name_enc: string | null; account_number_enc: string | null; upi_id_enc: string | null;
  account_last4: string; ifsc: string; proof_document_id: string; status: VersionStatus; change_request_id: string | null;
  created_at: Date; checked_by: string | null; checked_at: Date | null; check_note: string | null; effective_from: Date | null;
}

const field = (versionId: string, name: string) => `bank:${versionId}:${name}`;

async function decrypt(db: Db, r: Row, keys: Keys) {
  // Removed once the keeping period passed (retention, #82); such a version is never payable.
  if (r.holder_name_enc === null || r.account_number_enc === null) throw new BankError("removed", "These bank details were removed after the period they are kept for");
  const dek = await dataKey(db, r.student_person_id, keys);
  return {
    holderName: decryptValue(dek, r.student_person_id, field(r.id, "holder"), r.holder_name_enc),
    accountNumber: decryptValue(dek, r.student_person_id, field(r.id, "account"), r.account_number_enc),
    upiId: r.upi_id_enc ? decryptValue(dek, r.student_person_id, field(r.id, "upi"), r.upi_id_enc) : null,
  };
}

/** Refuses while details wait for a sponsor; otherwise says whether this would change a verified account. */
async function assertNoCheckWaiting(db: Db, studentPersonId: string): Promise<boolean> {
  const { rows } = await db.query<{ status: VersionStatus }>("SELECT status FROM bank_account_versions WHERE student_person_id = $1 AND status IN ('pending_check', 'review', 'verified')", [studentPersonId]);
  if (rows.some((r) => r.status !== "verified")) throw new BankError("in_progress", "Your bank details are already waiting for a check. You can change them after that.");
  return rows.length > 0;
}

const defaultDeps = (): Deps => ({ delivery: getDelivery(), baseUrl: parseEnv().PUBLIC_BASE_URL });

export type SubmitResult = { status: "pending_check" } | { status: "otp_sent" };

/**
 * The student enters bank details with a photo. The first entry goes straight to a sponsor. A change first needs
 * the code sent to the student's registered mobile and email (verifyBankChange).
 */
export async function submitBankDetails(
  pool: Pool, p: BankInput & { studentPersonId: string; proofFile: Buffer }, ctx: Ctx = {}, now = new Date(), deps: Deps = defaultDeps(), keys: Keys = getKeys(),
): Promise<SubmitResult> {
  const problems = bankProblems(p);
  if (problems.length > 0) throw new BankError("invalid", "The bank details have mistakes", problems);
  const b = clean(p);
  const isChange = await assertNoCheckWaiting(pool, p.studentPersonId); // before the upload, so a refused entry stores nothing
  if (isChange && !(await allowRate(pool, "otpPerPerson", p.studentPersonId, now))) throw new BankError("rate_limited", "Too many codes. Try again later.");

  const id = randomUUID();
  // The photo is checked, scanned and stored first (it may wait in quarantine; the sponsor sees it once it passes).
  const doc = await uploadDocument(pool, { ownerPersonId: p.studentPersonId, uploadedBy: p.studentPersonId, file: p.proofFile, kind: "bank_proof", subjectType: "bank_account_version", subjectId: id }, ctx, now, { scanner: deps.scanner }, keys);

  return withTransaction(pool, async (db): Promise<SubmitResult> => {
    // One entry at a time per student: two forms sent at once must not both pass the check above.
    await db.query("SELECT 1 FROM persons WHERE id = $1 FOR UPDATE", [p.studentPersonId]);
    if ((await assertNoCheckWaiting(db, p.studentPersonId)) !== isChange) throw new BankError("in_progress", "Your bank details changed meanwhile. Try again.");
    // A change that was started but never confirmed with its code is replaced by this one.
    const stale = await db.query<{ id: string; change_request_id: string | null }>(
      "UPDATE bank_account_versions SET status = 'cancelled' WHERE student_person_id = $1 AND status = 'otp_pending' RETURNING id, change_request_id", [p.studentPersonId],
    );
    for (const s of stale.rows) if (s.change_request_id) await db.query("UPDATE contact_change_requests SET status = 'cancelled', cancelled_at = $2, cancel_reason = 'replaced' WHERE id = $1 AND status = 'otp_pending'", [s.change_request_id, now]);

    const version = ((await db.query<{ v: number | null }>("SELECT max(version) AS v FROM bank_account_versions WHERE student_person_id = $1", [p.studentPersonId])).rows[0]!.v ?? 0) + 1;
    let changeRequestId: string | null = null;
    if (isChange) {
      changeRequestId = (await db.query<{ id: string }>(
        "INSERT INTO contact_change_requests (person_id, field, status, report_token_hash, created_at) VALUES ($1, 'bank', 'otp_pending', $2, $3) RETURNING id",
        [p.studentPersonId, hashToken(newToken()), now],
      )).rows[0]!.id;
    }
    const dek = await dataKey(db, p.studentPersonId, keys);
    const enc = (name: string, v: string) => encryptValue(dek, p.studentPersonId, field(id, name), v);
    await db.query(
      `INSERT INTO bank_account_versions (id, student_person_id, version, holder_name_enc, account_number_enc, upi_id_enc, account_last4, ifsc, proof_document_id, status, change_request_id, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [id, p.studentPersonId, version, enc("holder", b.holderName), enc("account", b.accountNumber), b.upiId ? enc("upi", b.upiId) : null,
       b.accountNumber.slice(-4), b.ifsc, doc.documentId, isChange ? "otp_pending" : "pending_check", changeRequestId, now],
    );
    await appendAudit(db, { actorPersonId: p.studentPersonId, actorRole: "student", action: isChange ? "bank.change_requested" : "bank.entered", entityType: "bank_account_version", entityId: id, reason: `v${version}`, ...auditCtx(ctx) }, keys);
    if (!isChange) return { status: "pending_check" };
    const contacts = await getFields(db, p.studentPersonId, ["mobile", "email"], keys);
    await issueOtp(db, deps, keys, p.studentPersonId, "bank", contacts.mobile, contacts.email, now);
    return { status: "otp_sent" };
  });
}

/** The code confirms the change: it goes to a sponsor, the 48 hours start, and the old contacts are alerted. */
export async function verifyBankChange(
  pool: Pool, p: { studentPersonId: string; code: string }, ctx: Ctx = {}, now = new Date(), deps: Deps = defaultDeps(), keys: Keys = getKeys(),
): Promise<{ applyAfter: Date }> {
  return withTransaction(pool, async (db) => {
    const v = (await db.query<{ id: string; change_request_id: string }>(
      "SELECT id, change_request_id FROM bank_account_versions WHERE student_person_id = $1 AND status = 'otp_pending' FOR UPDATE", [p.studentPersonId],
    )).rows[0];
    if (!v) throw new BankError("no_change_pending", "There is no bank change waiting for a code");
    if (!(await checkOtp(db, keys, p.studentPersonId, "bank", p.code, now))) throw new BankError("wrong_code", "That code is wrong or has expired");
    const applyAfter = new Date(now.getTime() + COOLING_OFF_MS);
    const token = newToken();
    await db.query("UPDATE contact_change_requests SET status = 'cooling_off', verified_at = $2, apply_after = $3, report_token_hash = $4 WHERE id = $1", [v.change_request_id, now, applyAfter, hashToken(token)]);
    await db.query("UPDATE bank_account_versions SET status = 'pending_check' WHERE id = $1", [v.id]);
    const contacts = await getFields(db, p.studentPersonId, ["mobile", "email"], keys);
    await notify(deps, contacts, "contact.change_requested", { field: "bank account", link: `${deps.baseUrl ?? parseEnv().PUBLIC_BASE_URL}/report/${token}` });
    await appendAudit(db, { actorPersonId: p.studentPersonId, actorRole: "student", action: "bank.cooling_off_started", entityType: "bank_account_version", entityId: v.id, ...auditCtx(ctx) }, keys);
    return { applyAfter };
  });
}

export interface BankCheckItem {
  versionId: string; studentPersonId: string; version: number; status: "pending_check" | "review"; holderName: string; accountNumber: string;
  ifsc: string; upiId: string | null; proofDocumentId: string; isChange: boolean; previousHolderName: string | null; createdAt: Date; checkNote: string | null;
  student: { name: string | null; studentId: string | null; passingYear: number }; card: CardOnFile | null;
  /** The account holder is not the student, as far as the names tell. */
  nameDiffers: boolean;
}

/** The student behind some bank details, and whether the account or their ID card needs explaining. */
async function studentBehind(db: Db, personId: string, holderName: string, keys: Keys): Promise<Pick<BankCheckItem, "student" | "card" | "nameDiffers">> {
  const f = await getFields(db, personId, ["name", "student_id"], keys);
  const passingYear = (await db.query<{ passing_year: number }>("SELECT passing_year FROM students WHERE person_id = $1", [personId])).rows[0]!.passing_year;
  return { student: { name: f.name ?? null, studentId: f.student_id ?? null, passingYear }, card: await cardOf(db, personId), nameDiffers: holderDiffers(holderName, f.name ?? "") };
}

/** The sponsors' list of bank details to check, oldest first, with the full number to add as a beneficiary. */
export async function bankChecks(db: Db, keys: Keys = getKeys()): Promise<BankCheckItem[]> {
  const { rows } = await db.query<Row>("SELECT * FROM bank_account_versions WHERE status IN ('pending_check', 'review') ORDER BY created_at");
  const out: BankCheckItem[] = [];
  for (const r of rows) {
    const d = await decrypt(db, r, keys);
    const prev = (await db.query<Row>("SELECT * FROM bank_account_versions WHERE student_person_id = $1 AND status = 'verified'", [r.student_person_id])).rows[0];
    out.push({
      versionId: r.id, studentPersonId: r.student_person_id, version: r.version, status: r.status as "pending_check" | "review", ...d, ifsc: r.ifsc,
      proofDocumentId: r.proof_document_id, isChange: r.change_request_id !== null, previousHolderName: prev ? (await decrypt(db, prev, keys)).holderName : null,
      createdAt: r.created_at, checkNote: r.check_note, ...(await studentBehind(db, r.student_person_id, d.holderName, keys)),
    });
  }
  return out;
}

/** The student's ID card, only while their bank details wait for a check. */
export async function bankCheckCard(pool: Pool, p: { versionId: string; sponsorPersonId: string }, ctx: Ctx = {}, keys: Keys = getKeys()): Promise<{ bytes: Buffer; mime: string }> {
  return withTransaction(pool, async (db) => {
    const v = (await db.query<{ student_person_id: string }>("SELECT student_person_id FROM bank_account_versions WHERE id = $1 AND status IN ('pending_check', 'review')", [p.versionId])).rows[0];
    const card = v ? await ownCard(db, v.student_person_id, keys) : null;
    if (!v || !card) throw new BankError("not_found", "There is no ID card to show for these bank details");
    await logView(db, { actorPersonId: p.sponsorPersonId, actorRole: "sponsor", entityType: "document", entityId: (await cardOf(db, v.student_person_id))!.applicationId, subjectPersonId: v.student_person_id, ...(ctx.requestId ? { requestId: ctx.requestId } : {}), ...(ctx.ip ? { ip: ctx.ip } : {}), ...(ctx.device ? { device: ctx.device } : {}) }, keys);
    return card;
  });
}

/** The latest version of the photo for a version, to open with readDocumentVersion. */
export async function proofVersionId(db: Db, bankVersionId: string): Promise<string> {
  const r = (await db.query<{ id: string }>(
    `SELECT dv.id FROM bank_account_versions b JOIN document_versions dv ON dv.document_id = b.proof_document_id
      WHERE b.id = $1 ORDER BY dv.version DESC LIMIT 1`, [bankVersionId],
  )).rows[0];
  if (!r) throw new BankError("not_found", "Unknown bank details");
  return r.id;
}

/**
 * A sponsor has looked at the photo and added the beneficiary. Name matches → verified (payable once any 48 hour
 * wait is over). Mismatch → manual review, where a sponsor can still verify it (with a note) or reject it.
 */
export async function checkBankDetails(
  pool: Pool, p: { versionId: string; sponsorPersonId: string; nameMatches: boolean; note?: string | null }, now = new Date(), keys: Keys = getKeys(),
): Promise<{ status: "verified" | "review"; effectiveFrom: Date | null }> {
  return withTransaction(pool, async (db) => {
    const v = (await db.query<Row>("SELECT * FROM bank_account_versions WHERE id = $1 FOR UPDATE", [p.versionId])).rows[0];
    if (!v) throw new BankError("not_found", "Unknown bank details");
    if (v.status !== "pending_check" && v.status !== "review") throw new BankError("not_checkable", `These bank details are ${v.status.replace("_", " ")}`);
    if (v.student_person_id === p.sponsorPersonId) throw new BankError("same_person", "You cannot check your own bank details");
    const note = p.note?.trim().slice(0, 500) || null;
    if (v.status === "review" && p.nameMatches && !note) throw new BankError("invalid", "Say why the details are accepted after the name did not match");
    if (p.nameMatches && !note) {
      const s = await studentBehind(db, v.student_person_id, (await decrypt(db, v, keys)).holderName, keys);
      if (s.nameDiffers) throw new BankError("invalid", "The account holder's name is not the student's. Say why it is accepted");
      if (s.card?.warnings.length) throw new BankError("invalid", "The ID card has a warning. Say why it is accepted");
    }
    if (!p.nameMatches) {
      if (v.status === "review") throw new BankError("not_checkable", "Already in manual review: verify it with a note, or reject it");
      await db.query("UPDATE bank_account_versions SET status = 'review', checked_by = $2, checked_at = $3, check_note = $4 WHERE id = $1", [v.id, p.sponsorPersonId, now, note ?? "name does not match"]);
      await appendAudit(db, { actorPersonId: p.sponsorPersonId, actorRole: "sponsor", action: "bank.name_mismatch", entityType: "bank_account_version", entityId: v.id, reason: note }, keys);
      return { status: "review" as const, effectiveFrom: null };
    }
    const cr = v.change_request_id
      ? (await db.query<{ apply_after: Date | null; status: string }>("SELECT apply_after, status FROM contact_change_requests WHERE id = $1", [v.change_request_id])).rows[0]!
      : null;
    if (cr && cr.status !== "cooling_off") throw new BankError("not_checkable", "This change was cancelled");
    const effectiveFrom = cr?.apply_after && cr.apply_after > now ? cr.apply_after : now;
    await db.query("UPDATE bank_account_versions SET status = 'superseded' WHERE student_person_id = $1 AND status = 'verified'", [v.student_person_id]);
    await db.query("UPDATE bank_account_versions SET status = 'verified', checked_by = $2, checked_at = $3, check_note = $4, effective_from = $5 WHERE id = $1", [v.id, p.sponsorPersonId, now, note, effectiveFrom]);
    await appendAudit(db, { actorPersonId: p.sponsorPersonId, actorRole: "sponsor", action: "bank.verified", entityType: "bank_account_version", entityId: v.id, reason: note }, keys);
    await notifyInApp(db, { personId: v.student_person_id, template: "bank.verified", vars: { last4: v.account_last4 } }, now);
    return { status: "verified" as const, effectiveFrom };
  });
}

/** After manual review the details are refused; the student enters them again. */
export async function rejectBankDetails(pool: Pool, p: { versionId: string; sponsorPersonId: string; reason: string }, now = new Date(), keys: Keys = getKeys()): Promise<void> {
  const reason = p.reason?.trim() ?? "";
  if (reason.length < 3 || reason.length > 500) throw new BankError("invalid", "Give a reason (3 to 500 characters)");
  await withTransaction(pool, async (db) => {
    const v = (await db.query<Row>("SELECT * FROM bank_account_versions WHERE id = $1 FOR UPDATE", [p.versionId])).rows[0];
    if (!v) throw new BankError("not_found", "Unknown bank details");
    if (v.status !== "pending_check" && v.status !== "review") throw new BankError("not_checkable", `These bank details are ${v.status.replace("_", " ")}`);
    await db.query("UPDATE bank_account_versions SET status = 'rejected', checked_by = $2, checked_at = $3, check_note = $4 WHERE id = $1", [v.id, p.sponsorPersonId, now, reason]);
    if (v.change_request_id) await db.query("UPDATE contact_change_requests SET status = 'cancelled', cancelled_at = $2, cancel_reason = 'rejected by sponsor' WHERE id = $1 AND status IN ('otp_pending', 'cooling_off')", [v.change_request_id, now]);
    await appendAudit(db, { actorPersonId: p.sponsorPersonId, actorRole: "sponsor", action: "bank.rejected", entityType: "bank_account_version", entityId: v.id, reason }, keys);
    await notifyInApp(db, { personId: v.student_person_id, template: "bank.rejected", vars: { reason } }, now);
  });
}

/** Marks bank changes whose 48 hours are over and that were verified as applied, so they stop counting as pending. */
export async function closeFinishedBankChanges(db: Db, now = new Date()): Promise<number> {
  const r = await db.query(
    `UPDATE contact_change_requests c SET status = 'applied', applied_at = $1
      WHERE c.field = 'bank' AND c.status = 'cooling_off' AND c.apply_after <= $1
        AND EXISTS (SELECT 1 FROM bank_account_versions b WHERE b.change_request_id = c.id AND b.status IN ('verified', 'superseded'))`, [now],
  );
  return r.rowCount ?? 0;
}

export type Payee =
  | { ok: true; versionId: string; holderName: string; accountNumber: string; ifsc: string; upiId: string | null; last4: string }
  | { ok: false; reason: "no_bank_details" | "not_verified" | "change_in_progress" | "cooling_off"; until?: Date };

/**
 * Where a payment to this student may go right now, or why it may not. No payment before a sponsor has verified the
 * account; none while a change is being checked; none to a changed account until its 48 hours are over.
 */
export async function payeeFor(db: Db, studentPersonId: string, now = new Date(), keys: Keys = getKeys()): Promise<Payee> {
  const { rows } = await db.query<Row>("SELECT * FROM bank_account_versions WHERE student_person_id = $1 AND status IN ('pending_check', 'review', 'verified')", [studentPersonId]);
  const verified = rows.find((r) => r.status === "verified");
  if (rows.some((r) => r.status !== "verified")) return { ok: false, reason: verified ? "change_in_progress" : "not_verified" };
  if (!verified) {
    const any = (await db.query("SELECT 1 FROM bank_account_versions WHERE student_person_id = $1 LIMIT 1", [studentPersonId])).rows.length > 0;
    return { ok: false, reason: any ? "not_verified" : "no_bank_details" };
  }
  if (verified.effective_from! > now) return { ok: false, reason: "cooling_off", until: verified.effective_from! };
  return { ok: true, versionId: verified.id, ...(await decrypt(db, verified, keys)), ifsc: verified.ifsc, last4: verified.account_last4 };
}

/** The payee as it was for one version (a payment's snapshot), for the ready-to-pay list and records. */
export async function bankVersion(db: Db, versionId: string, keys: Keys = getKeys()) {
  const r = (await db.query<Row>("SELECT * FROM bank_account_versions WHERE id = $1", [versionId])).rows[0];
  if (!r) throw new BankError("not_found", "Unknown bank details");
  return { versionId: r.id, ...(await decrypt(db, r, keys)), ifsc: r.ifsc, last4: r.account_last4 };
}

/** What the student sees: the account in use and any change in progress, last 4 digits only. */
export async function myBankDetails(db: Db, studentPersonId: string, now = new Date()) {
  const { rows } = await db.query<Row>("SELECT * FROM bank_account_versions WHERE student_person_id = $1 AND status IN ('otp_pending', 'pending_check', 'review', 'verified', 'rejected') ORDER BY version DESC", [studentPersonId]);
  const show = (r: Row | undefined) => r && { version: r.version, last4: r.account_last4, ifsc: r.ifsc, status: r.status, effectiveFrom: r.effective_from, note: r.status === "rejected" ? r.check_note : null };
  const current = rows.find((r) => r.status === "verified");
  const latest = rows[0];
  return {
    current: show(current) ?? null,
    inProgress: latest && latest !== current ? show(latest) : null,
    payable: current ? current.effective_from! <= now && !rows.some((r) => ["pending_check", "review"].includes(r.status)) : false,
  };
}
