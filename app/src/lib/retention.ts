import type { Pool } from "pg";
import { CLAIM_FORM_DOCUMENT_KINDS } from "./claim-documents";
import { appendAudit } from "./audit";
import { CLAIM_STATUSES, isClosed } from "./claim-status";
import { getKeys } from "./crypto";
import type { Keys } from "./crypto";
import type { Db } from "./db-types";
import { academicYearEnd, academicYearStart, effectiveEndYear } from "./lifecycle";
import { currentRuleSet } from "./settings";
import { withTransaction } from "./tx";

/**
 * Retention (issue #82, plan section 11): personal data is removed once its keeping period has passed. Only personal data:
 * every claim, payment, amount, date, UTR, ledger entry and audit row stays, so the money trail is whole.
 *
 * | What is removed                                             | When (rules)                                                       |
 * |-------------------------------------------------------------|--------------------------------------------------------------------|
 * | Bank account number, holder name, UPI id, passbook photo    | graduation + `bank_details_extra_years_after_graduation` (1), and   |
 * |                                                             | only once every claim of the student is closed                     |
 * | Claim proofs, bills, completion proofs (the files)          | `claim_documents_years` (8) after the claim closed                  |
 * | Payment screenshots (the files)                             | `payment_records_years` (8) after the payment was recorded          |
 * | A bank statement line's description and reference           | `payment_records_years` (8) after the transaction date              |
 *
 * What stays: the last 4 digits and IFSC of an account (so an old payment still says where it went), each document's
 * record (kind, date, size, fingerprint), every row of claims, payments, statement lines, the ledger and the audit log (they
 * hold only ids and encrypted values: the link to a person is cut when that person is erased, see privacy.ts). The
 * fallback sign-up photos have their own 90-day rule (fallback.ts). Removed bank details are no longer payable: a student
 * still in their claim window enters their account again for a new claim.
 */
export interface RetentionReport { bankStudents: number; documents: number; statementLines: number }
/** Limits a run to these students and statement imports (tests share one database; like the lifecycle sweep's `only`). */
export interface RetentionScope { persons: string[]; imports: string[] }

const BATCH = 500;
const CLOSED = CLAIM_STATUSES.filter(isClosed);
const yearsBefore = (now: Date, years: number): Date => { const x = new Date(now); x.setUTCFullYear(x.getUTCFullYear() - years); return x; };
const addYears = (d: Date, years: number): Date => { const x = new Date(d); x.setUTCFullYear(x.getUTCFullYear() + years); return x; };

/** Empties the bytes of every version of these documents not yet removed. Returns how many versions were emptied. */
async function purgeDocuments(db: Db, documentIds: string[], now: Date): Promise<number> {
  if (documentIds.length === 0) return 0;
  return (await db.query("UPDATE document_versions SET content_enc = NULL, purged_at = $2 WHERE document_id = ANY($1) AND purged_at IS NULL", [documentIds, now])).rowCount ?? 0;
}

/** When a student's bank details may go: graduation (the start of the academic year after their last one) plus the rule's years. */
export async function bankDetailsDue(db: Db, personId: string): Promise<Date | null> {
  const end = await effectiveEndYear(db, personId);
  if (end === null) return null;
  const v = (await currentRuleSet(db)).values;
  return addYears(academicYearStart(end + 1, v.academic_year_start_month), v.bank_details_extra_years_after_graduation);
}

async function purgeBankDetails(pool: Pool, now: Date, only?: RetentionScope): Promise<number> {
  // Due once the academic year ending (last year + 1 + extra years) has begun: academicYearStart(E) <= now ⟺ academicYearEnd(now) >= E.
  // The whole test is in SQL, so students not yet due never fill the batch.
  const v = (await currentRuleSet(pool)).values;
  const lastDueEnd = academicYearEnd(now, v.academic_year_start_month) - 1 - v.bank_details_extra_years_after_graduation;
  const { rows } = await pool.query<{ person_id: string }>(
    `SELECT s.person_id FROM students s
      WHERE s.erased_at IS NULL AND ($4::uuid[] IS NULL OR s.person_id = ANY($4))
        AND GREATEST(s.passing_year, COALESCE((SELECT max(r.extended_to) FROM graduation_reviews r WHERE r.person_id = s.person_id AND r.decision = 'keep_active'), 0)) <= $3
        AND EXISTS (SELECT 1 FROM bank_account_versions b WHERE b.student_person_id = s.person_id AND b.purged_at IS NULL)
        AND NOT EXISTS (SELECT 1 FROM claims c WHERE c.student_person_id = s.person_id AND NOT (c.status = ANY($1)))
      ORDER BY s.person_id LIMIT $2`, [CLOSED, BATCH, lastDueEnd, only?.persons ?? null]);
  let n = 0;
  for (const r of rows) {
    await withTransaction(pool, async (db) => {
      await db.query("SELECT 1 FROM students WHERE person_id = $1 FOR UPDATE", [r.person_id]);
      const due = await bankDetailsDue(db, r.person_id);
      if (!due || due > now) return;
      // Checked again under the lock: a claim opened meanwhile keeps the account.
      if ((await db.query("SELECT 1 FROM claims WHERE student_person_id = $1 AND NOT (status = ANY($2)) LIMIT 1", [r.person_id, CLOSED])).rows.length > 0) return;
      const proofs = (await db.query<{ proof_document_id: string }>(
        `UPDATE bank_account_versions
            SET status = CASE WHEN status = 'verified' THEN 'superseded' WHEN status IN ('otp_pending', 'pending_check', 'review') THEN 'cancelled' ELSE status END,
                holder_name_enc = NULL, account_number_enc = NULL, upi_id_enc = NULL, purged_at = $2
          WHERE student_person_id = $1 AND purged_at IS NULL RETURNING proof_document_id`, [r.person_id, now])).rows;
      await purgeDocuments(db, proofs.map((p) => p.proof_document_id), now);
      n++;
    });
  }
  return n;
}

async function purgeOldDocuments(pool: Pool, now: Date, only?: RetentionScope): Promise<number> {
  const v = (await currentRuleSet(pool)).values;
  return withTransaction(pool, async (db) => {
    // Claim files: the claim closed more than claim_documents_years ago (its last status change is when it closed).
    const claimDocs = (await db.query<{ id: string }>(
      `SELECT d.id FROM documents d JOIN claims c ON c.id::text = d.subject_id
        WHERE d.subject_type = 'claim' AND d.kind = ANY($5) AND c.status = ANY($1)
          AND (SELECT max(e.occurred_at) FROM claim_events e WHERE e.claim_id = c.id AND e.kind = 'status') <= $2
          AND EXISTS (SELECT 1 FROM document_versions x WHERE x.document_id = d.id AND x.purged_at IS NULL)
          AND ($4::uuid[] IS NULL OR c.student_person_id = ANY($4))
        LIMIT $3`, [CLOSED, yearsBefore(now, v.claim_documents_years), BATCH, only?.persons ?? null, CLAIM_FORM_DOCUMENT_KINDS])).rows.map((r) => r.id);
    // Payment screenshots: recorded more than payment_records_years ago.
    const payDocs = (await db.query<{ id: string }>(
      `SELECT p.screenshot_document_id AS id FROM payments p JOIN claims c ON c.id = p.claim_id
        WHERE p.screenshot_document_id IS NOT NULL AND p.recorded_at <= $1
          AND EXISTS (SELECT 1 FROM document_versions x WHERE x.document_id = p.screenshot_document_id AND x.purged_at IS NULL)
          AND ($3::uuid[] IS NULL OR c.student_person_id = ANY($3))
        LIMIT $2`, [yearsBefore(now, v.payment_records_years), BATCH, only?.persons ?? null])).rows.map((r) => r.id);
    return purgeDocuments(db, [...claimDocs, ...payDocs], now);
  });
}

async function purgeStatementText(pool: Pool, now: Date, only?: RetentionScope): Promise<number> {
  const v = (await currentRuleSet(pool)).values;
  return (await pool.query(
    `UPDATE bank_statement_lines SET narration = '', reference = '', purged_at = $1
      WHERE id IN (SELECT id FROM bank_statement_lines WHERE purged_at IS NULL AND txn_date <= ($2::timestamptz AT TIME ZONE 'Asia/Kolkata')::date
                      AND ($4::uuid[] IS NULL OR import_id = ANY($4)) LIMIT $3)`,
    [now, yearsBefore(now, v.payment_records_years), BATCH, only?.imports ?? null])).rowCount ?? 0;
}

/** The daily job. Each kind is removed in batches; what is left is taken on the next run. One audit row says how much went. */
export async function runRetention(pool: Pool, now = new Date(), opts: { only?: RetentionScope; keys?: Keys } = {}): Promise<RetentionReport> {
  const keys = opts.keys ?? getKeys();
  const report: RetentionReport = {
    bankStudents: await purgeBankDetails(pool, now, opts.only),
    documents: await purgeOldDocuments(pool, now, opts.only),
    statementLines: await purgeStatementText(pool, now, opts.only),
  };
  if (report.bankStudents + report.documents + report.statementLines > 0) {
    await appendAudit(pool, { actorPersonId: null, actorRole: "system", action: "retention.purged", entityType: "retention", entityId: now.toISOString().slice(0, 10),
      reason: `bank details of ${report.bankStudents} students, ${report.documents} document versions, ${report.statementLines} statement descriptions` }, keys);
  }
  return report;
}
