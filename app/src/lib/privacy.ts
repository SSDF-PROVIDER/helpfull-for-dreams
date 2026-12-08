import { PDFDocument, StandardFonts, rgb } from "pdf-lib";
import type { Pool } from "pg";
import { appendAudit } from "./audit";
import { myBankDetails } from "./bank";
import { isClosed, STATUS_LABELS } from "./claim-status";
import type { ClaimStatus } from "./claim-status";
import { getKeys } from "./crypto";
import type { Keys } from "./crypto";
import type { Db } from "./db-types";
import { DomainError } from "./domain-error";
import { notify } from "./notifications";
import { destroyPersonData, getFields, KeyDestroyedError } from "./personal-data";
import { currentRuleSet } from "./settings";
import { DAY_MS } from "./time";
import { withTransaction } from "./tx";
import { latinOnly } from "./watermark";

/**
 * A student's privacy rights (issue #82, plan section 11, DPDP Act).
 *
 * Download my data: a summary of what the fund holds about the student, as JSON and as a PDF, made at once (the plan's limit
 * is 7 days): their details, bank account (last 4 digits only, as everywhere outside the payment step), claims, payments,
 * help requests and consents. Each download is in the audit log.
 *
 * Erasure: the student asks; the request waits until it can be carried out, and the student can cancel it until then.
 * It is carried out (by the daily job) once
 *  - every claim is closed and nothing is owed (no open deduction),
 *  - the period claim documents and payment records are kept for (the rules `claim_documents_years` and
 *    `payment_records_years`, 8 years by default) has passed since the last claim closed, and
 *  - ERASURE_GRACE_DAYS have passed since the request (a mistaken press can still be undone).
 * Erasure destroys the person's key and stored values (crypto-shredding: every document, message, bank detail and audit
 * value encrypted under it becomes unreadable; the audit log and ledger keep only the id, so the hash chain and the money
 * trail stay intact), removes the password, ends every session and closes the account. The student record keeps only the
 * id and passing year the claims point to.
 */
export class PrivacyError extends DomainError {
  declare code: "not_found" | "erased" | "none_waiting";
  constructor(code: PrivacyError["code"], message: string) { super(code, message, { not_found: 404, erased: 410, none_waiting: 409 }[code]); }
}

export const ERASURE_GRACE_DAYS = 7;

const addYears = (d: Date, years: number): Date => { const x = new Date(d); x.setUTCFullYear(x.getUTCFullYear() + years); return x; };

export interface ErasureCheck {
  /** What must happen first, in words for the student (empty when only time stands in the way). */
  blockers: string[];
  /** The earliest the records may go, given the keeping periods (null while blockers remain). */
  recordsKeptUntil: Date | null;
  /** How many years claim and payment records are kept after the last claim closes (the rules). */
  keepYears: number;
}

/** Whether the student's data may be erased, and from when. */
export async function erasureCheck(db: Db, personId: string): Promise<ErasureCheck> {
  const claims = (await db.query<{ id: string; status: ClaimStatus; closed_at: Date | null }>(
    `SELECT c.id, c.status, (SELECT max(e.occurred_at) FROM claim_events e WHERE e.claim_id = c.id AND e.kind = 'status') AS closed_at
       FROM claims c WHERE c.student_person_id = $1`, [personId])).rows;
  const blockers: string[] = [];
  const open = claims.filter((c) => !isClosed(c.status));
  if (open.length > 0) blockers.push(`${open.length} claim${open.length === 1 ? " is" : "s are"} still open: finish or cancel ${open.length === 1 ? "it" : "them"} first`);
  const owed = (await db.query("SELECT 1 FROM student_deductions WHERE student_person_id = $1 AND status = 'open' LIMIT 1", [personId])).rows.length > 0;
  if (owed) blockers.push("money is still owed to the fund on a claim");
  const v = (await currentRuleSet(db)).values;
  const years = Math.max(v.claim_documents_years, v.payment_records_years);
  if (blockers.length > 0) return { blockers, recordsKeptUntil: null, keepYears: years };
  const lastClosed = claims.reduce<Date | null>((m, c) => (c.closed_at && (!m || c.closed_at > m) ? c.closed_at : m), null);
  return { blockers, recordsKeptUntil: lastClosed ? addYears(lastClosed, years) : null, keepYears: years };
}

export interface ErasureState {
  erased: boolean;
  request: { id: string; requestedAt: Date } | null;
  check: ErasureCheck;
  /** When a waiting request would be carried out, if nothing changes (null while blockers remain). */
  carriedOutFrom: Date | null;
}

const waitingRequest = async (db: Db, personId: string) =>
  (await db.query<{ id: string; requested_at: Date }>("SELECT id, requested_at FROM erasure_requests WHERE person_id = $1 AND status = 'waiting'", [personId])).rows[0];

/** When a request made (or to be made) at `requestedAt` would be carried out. */
const dueFrom = (check: ErasureCheck, requestedAt: Date): Date | null => {
  if (check.blockers.length > 0) return null;
  const grace = new Date(requestedAt.getTime() + ERASURE_GRACE_DAYS * DAY_MS);
  return check.recordsKeptUntil && check.recordsKeptUntil > grace ? check.recordsKeptUntil : grace;
};

export async function erasureState(db: Db, personId: string, now = new Date()): Promise<ErasureState> {
  const erased = (await db.query<{ erased_at: Date | null }>("SELECT erased_at FROM students WHERE person_id = $1", [personId])).rows[0]?.erased_at != null;
  const r = await waitingRequest(db, personId);
  const check = await erasureCheck(db, personId);
  return { erased, request: r ? { id: r.id, requestedAt: r.requested_at } : null, check, carriedOutFrom: dueFrom(check, r?.requested_at ?? now) };
}

const dateWords = (d: Date) => d.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" });

/** The student asks for erasure. A second request while one waits returns the waiting one. */
export async function requestErasure(pool: Pool, personId: string, now = new Date(), keys: Keys = getKeys()): Promise<ErasureState> {
  await withTransaction(pool, async (db) => {
    const s = (await db.query<{ erased_at: Date | null }>("SELECT erased_at FROM students WHERE person_id = $1 FOR UPDATE", [personId])).rows[0];
    if (!s) throw new PrivacyError("not_found", "Unknown student");
    if (s.erased_at) throw new PrivacyError("erased", "Your details have already been erased");
    if (await waitingRequest(db, personId)) return;
    await db.query("INSERT INTO erasure_requests (person_id, requested_at) VALUES ($1,$2)", [personId, now]);
    await appendAudit(db, { actorPersonId: personId, actorRole: "student", action: "privacy.erasure_requested", entityType: "student", entityId: personId, subjectPersonId: personId }, keys);
    const from = dueFrom(await erasureCheck(db, personId), now);
    await notify(db, { personId, template: "privacy.erasure_requested", vars: { when: from ? dateWords(from) : "once your claims are closed" }, dedupeKey: `privacy.erasure:${now.getTime()}` }, now);
  });
  return erasureState(pool, personId, now);
}

/** The student changes their mind while the request waits. */
export async function cancelErasure(pool: Pool, personId: string, now = new Date(), keys: Keys = getKeys()): Promise<ErasureState> {
  await withTransaction(pool, async (db) => {
    const r = await db.query("UPDATE erasure_requests SET status = 'cancelled', ended_at = $2 WHERE person_id = $1 AND status = 'waiting'", [personId, now]);
    if (!r.rowCount) throw new PrivacyError("none_waiting", "You have no erasure request waiting");
    await appendAudit(db, { actorPersonId: personId, actorRole: "student", action: "privacy.erasure_cancelled", entityType: "student", entityId: personId, subjectPersonId: personId }, keys);
  });
  return erasureState(pool, personId, now);
}

/** Erases one student, in the caller's transaction: their key, values and password go; sessions end; the account closes. */
export async function erasePerson(db: Db, personId: string, now: Date, keys: Keys = getKeys()): Promise<void> {
  // Recorded first, while the person still exists as they were; the row holds no personal value, so the chain stays valid.
  await appendAudit(db, { actorPersonId: null, actorRole: "system", action: "privacy.erased", entityType: "student", entityId: personId, subjectPersonId: personId, reason: "erasure request (DPDP)" }, keys);
  await destroyPersonData(db, personId);
  await db.query("DELETE FROM student_credentials WHERE person_id = $1", [personId]);
  await db.query("UPDATE users SET status = 'deactivated' WHERE person_id = $1 AND status <> 'deactivated'", [personId]);
  await db.query("UPDATE sessions SET revoked_at = $2 WHERE person_id = $1 AND revoked_at IS NULL", [personId, now]);
  // Nothing more can be sent to them: the address can no longer be read.
  await db.query(`UPDATE notification_deliveries d SET status = 'skipped', error = 'the person was erased' FROM notifications n
                   WHERE n.id = d.notification_id AND n.person_id = $1 AND d.status = 'queued'`, [personId]);
  await db.query("UPDATE students SET erased_at = $2 WHERE person_id = $1", [personId, now]);
  await db.query("UPDATE erasure_requests SET status = 'done', ended_at = $2 WHERE person_id = $1 AND status = 'waiting'", [personId, now]);
}

/** The daily job: every waiting request that may now be carried out is. */
export async function runErasures(pool: Pool, now = new Date(), keys: Keys = getKeys()): Promise<{ erased: number; waiting: number; failed: number }> {
  const out = { erased: 0, waiting: 0, failed: 0 };
  const { rows } = await pool.query<{ person_id: string }>("SELECT person_id FROM erasure_requests WHERE status = 'waiting' ORDER BY requested_at");
  for (const r of rows) {
    try {
      const done = await withTransaction(pool, async (db) => {
        await db.query("SELECT 1 FROM students WHERE person_id = $1 FOR UPDATE", [r.person_id]);
        const req = await waitingRequest(db, r.person_id);
        const from = req ? dueFrom(await erasureCheck(db, r.person_id), req.requested_at) : null;
        if (!req || !from || from > now) return false;
        await erasePerson(db, r.person_id, now, keys);
        return true;
      });
      if (done) out.erased++; else out.waiting++;
    } catch (e) {
      out.failed++;
      console.error(`erasure failed for ${r.person_id}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return out;
}

// ---------- download my data ----------

export interface MyData {
  generatedAt: string;
  you: { name: string | null; studentId: string | null; mobile: string | null; email: string | null; passingYear: number; status: string; joinedOn: string };
  bankAccount: { last4: string; ifsc: string; status: string } | null;
  claims: { ref: string; category: string; type: string; status: string; amountRequestedRupees: number | null; amountApprovedRupees: number | null; submittedAt: string | null }[];
  payments: { ref: string; claim: string; amountRupees: number; utr: string; mode: string; paidOn: string; status: string }[];
  helpRequests: { claim: string; kind: string; status: string; openedAt: string }[];
  consents: { kind: string; version: string; acceptedAt: string }[];
  erasureRequest: { requestedAt: string } | null;
}

const rupees = (paise: string | number | null) => (paise === null ? null : Number(paise) / 100);

/** What the fund holds about the student. The download itself is recorded in the audit log. */
export async function myData(pool: Pool, personId: string, now = new Date(), keys: Keys = getKeys()): Promise<MyData> {
  return withTransaction(pool, async (db) => {
    const s = (await db.query<{ passing_year: number; status: string; activated_at: Date; erased_at: Date | null }>("SELECT passing_year, status, activated_at, erased_at FROM students WHERE person_id = $1", [personId])).rows[0];
    if (!s) throw new PrivacyError("not_found", "Unknown student");
    const f = await getFields(db, personId, ["name", "student_id", "mobile", "email"], keys).catch((e: unknown) => {
      if (e instanceof KeyDestroyedError) throw new PrivacyError("erased", "Your details have been erased");
      throw e;
    });
    const bank = (await myBankDetails(db, personId, now)).current;
    const claims = (await db.query<{ ref: string; name: string; claim_type: string; status: ClaimStatus; asked: string | null; approved: string | null; submitted_at: Date | null }>(
      `SELECT c.ref, v.name, c.claim_type, c.status, c.amount_requested_paise AS asked, c.amount_approved_paise AS approved, c.submitted_at
         FROM claims c JOIN category_versions v ON v.id = c.category_version_id WHERE c.student_person_id = $1 ORDER BY c.created_at`, [personId])).rows;
    const payments = (await db.query<{ ref: string; claim: string; amount_paise: string; utr: string; mode: string; paid_on: string; status: string }>(
      `SELECT p.ref, c.ref AS claim, p.amount_paise, p.utr, p.mode, to_char(p.paid_on, 'YYYY-MM-DD') AS paid_on, p.status
         FROM payments p JOIN claims c ON c.id = p.claim_id WHERE c.student_person_id = $1 ORDER BY p.recorded_at`, [personId])).rows;
    const tickets = (await db.query<{ claim: string; kind: string; status: string; created_at: Date }>(
      "SELECT c.ref AS claim, t.kind, t.status, t.created_at FROM tickets t JOIN claims c ON c.id = t.claim_id WHERE t.student_person_id = $1 ORDER BY t.created_at", [personId])).rows;
    const consents = (await db.query<{ kind: string; version: string; accepted_at: Date }>("SELECT kind, version, accepted_at FROM consents WHERE person_id = $1 ORDER BY accepted_at", [personId])).rows;
    const req = await waitingRequest(db, personId);
    await appendAudit(db, { actorPersonId: personId, actorRole: "student", action: "privacy.data_downloaded", entityType: "student", entityId: personId, subjectPersonId: personId }, keys);
    return {
      generatedAt: now.toISOString(),
      you: { name: f.name, studentId: f.student_id, mobile: f.mobile, email: f.email, passingYear: s.passing_year, status: s.status, joinedOn: s.activated_at.toISOString().slice(0, 10) },
      bankAccount: bank ? { last4: bank.last4, ifsc: bank.ifsc, status: bank.status } : null,
      claims: claims.map((c) => ({ ref: c.ref, category: c.name, type: c.claim_type, status: STATUS_LABELS[c.status], amountRequestedRupees: rupees(c.asked), amountApprovedRupees: rupees(c.approved), submittedAt: c.submitted_at?.toISOString() ?? null })),
      payments: payments.map((p) => ({ ref: p.ref, claim: p.claim, amountRupees: rupees(p.amount_paise)!, utr: p.utr, mode: p.mode, paidOn: p.paid_on, status: p.status })),
      helpRequests: tickets.map((t) => ({ claim: t.claim, kind: t.kind === "not_received" ? "payment not received" : "help", status: t.status, openedAt: t.created_at.toISOString() })),
      consents: consents.map((c) => ({ kind: c.kind, version: c.version, acceptedAt: c.accepted_at.toISOString() })),
      erasureRequest: req ? { requestedAt: req.requested_at.toISOString() } : null,
    };
  });
}

/** The same summary as a PDF. The standard PDF fonts write Latin text only; other characters show as "?" (the JSON has them all). */
export async function myDataPdf(d: MyData): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica), bold = await doc.embedFont(StandardFonts.HelveticaBold);
  doc.setTitle("Your data - Student Support and Development Fund");
  const [W, H, M, size] = [595, 842, 50, 10];
  let page = doc.addPage([W, H]), y = H - M;
  const line = (text: string, o: { b?: boolean; gap?: number } = {}) => {
    const words = latinOnly(text).split(" ");
    let cur = "";
    const flush = () => {
      if (y < M) { page = doc.addPage([W, H]); y = H - M; }
      page.drawText(cur, { x: M, y, size, font: o.b ? bold : font, color: rgb(0.1, 0.1, 0.1) });
      y -= size * 1.5; cur = "";
    };
    for (const w of words) { if ((o.b ? bold : font).widthOfTextAtSize(`${cur} ${w}`, size) > W - 2 * M && cur) flush(); cur = cur ? `${cur} ${w}` : w; }
    flush();
    y -= o.gap ?? 0;
  };
  const head = (t: string) => { y -= 6; line(t, { b: true, gap: 2 }); };
  line("Your data held by the Student Support and Development Fund", { b: true });
  line(`Made on ${d.generatedAt.slice(0, 10)}. The JSON download has the same, for other programs.`, { gap: 4 });
  head("You");
  line(`Name: ${d.you.name ?? "-"}   Student ID: ${d.you.studentId ?? "-"}   Passing year: ${d.you.passingYear}   Status: ${d.you.status}`);
  line(`Mobile: ${d.you.mobile ?? "-"}   Email: ${d.you.email ?? "-"}   Joined: ${d.you.joinedOn}`);
  head("Bank account");
  line(d.bankAccount ? `Account ending ${d.bankAccount.last4}, IFSC ${d.bankAccount.ifsc} (${d.bankAccount.status})` : "None");
  head(`Claims (${d.claims.length})`);
  for (const c of d.claims) line(`${c.ref}  ${c.category}, ${c.type}: ${c.status}. Asked Rs ${c.amountRequestedRupees ?? "-"}${c.amountApprovedRupees !== null ? `, approved Rs ${c.amountApprovedRupees}` : ""}${c.submittedAt ? `, sent ${c.submittedAt.slice(0, 10)}` : ""}`);
  head(`Payments (${d.payments.length})`);
  for (const p of d.payments) line(`${p.ref} on ${p.claim}: Rs ${p.amountRupees}, UTR ${p.utr}, ${p.mode}, paid ${p.paidOn} (${p.status})`);
  head(`Help requests (${d.helpRequests.length})`);
  for (const t of d.helpRequests) line(`${t.claim}: ${t.kind}, ${t.status}, opened ${t.openedAt.slice(0, 10)}`);
  head(`What you agreed to (${d.consents.length})`);
  for (const c of d.consents) line(`${c.kind}, version ${c.version}, on ${c.acceptedAt.slice(0, 10)}`);
  if (d.erasureRequest) { head("Erasure"); line(`You asked for your data to be erased on ${d.erasureRequest.requestedAt.slice(0, 10)}.`); }
  return doc.save();
}
