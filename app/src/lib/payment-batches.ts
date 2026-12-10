import { createHash } from "node:crypto";
import type { Pool } from "pg";
import { appendAudit } from "./audit";
import { bankVersion } from "./bank";
import { getClaim } from "./claims";
import { getKeys } from "./crypto";
import type { Keys } from "./crypto";
import type { Db } from "./db-types";
import { DomainError } from "./domain-error";
import { ADVISORY_LOCKS } from "./locks";
import { afterRefusal, assertGateOpen, payeeIndex, paymentGate } from "./payment-safety";
import { PaymentError, confirmPaymentFromStatement, insertPayment, normaliseUtr, openBatchOf, payeeOrThrow, trancheFor, utrProblem } from "./payments";
import { reservedFor } from "./ledger";
import { nextReference } from "./references";
import type { RequestCtx } from "./request-context";
import { auditCtx } from "./request-context";
import { withTransaction } from "./tx";

/**
 * Bulk payment batch export (issue #68, plan v0 section 6, optional bulk pay).
 *
 * A sponsor selects several READY TO PAY claims. In one locked step each is checked like pressing Pay (the pause,
 * the same-account hold, today's limit), marked "being paid" by the sponsor, and written to a file in the bank's
 * bulk-upload layout. The sponsor uploads the file in corporate net banking, where a second person approves it.
 * Each line carries its own reference; when the money leaves, the bank statement (#64) shows that reference with the
 * bank's UTR, and the import records the payment with that UTR and confirms it in one go (`recordFromStatement`).
 * A line the bank did not pay is cancelled by a sponsor, and the claim is back on the ready-to-pay list.
 *
 * The file layout depends on the bank (Phase 0 decision #6, still open). `BATCH_FORMATS` holds the layouts; the
 * generic one below is used until the bank's sample bulk file is added as its own layout.
 */
export class BatchError extends DomainError {
  constructor(code: "invalid" | "not_found" | "not_exported", message: string, extra: Record<string, unknown> = {}) {
    super(code, message, { invalid: 400, not_found: 404, not_exported: 409 }[code], extra);
  }
}

export const BATCH_MODES = ["neft", "rtgs", "imps"] as const;
export type BatchMode = (typeof BATCH_MODES)[number];
export const MAX_BATCH_ITEMS = 200;
/** A batch line is looked for on statements up to this many days after the file was made. */
export const BATCH_MATCH_DAYS = 10;

export interface BatchLine { reference: string; holderName: string; accountNumber: string; ifsc: string; amountPaise: number; mode: BatchMode; narration: string }
interface BatchFormat { description: string; fileExtension: string; contentType: string; render: (lines: BatchLine[]) => string }

/** A spreadsheet cannot run a value as a formula, and the bank's parser gets no stray commas or quotes. */
const cell = (v: string) => {
  const s = v.replace(/[\r\n]+/g, " ").trim();
  const safe = /^[=+\-@]/.test(s) ? `'${s}` : s;
  return /[",]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

export const BATCH_FORMATS: Record<string, BatchFormat> = {
  generic_csv: {
    description: "Generic CSV (until the trust's bank is chosen and its bulk-upload sample is added)",
    fileExtension: "csv",
    contentType: "text/csv; charset=utf-8",
    render: (lines) => [
      "Payment Type,Beneficiary Name,Beneficiary Account Number,IFSC,Amount,Customer Reference,Narration",
      ...lines.map((l) => [l.mode.toUpperCase(), l.holderName, l.accountNumber, l.ifsc, (l.amountPaise / 100).toFixed(2), l.reference, l.narration].map(cell).join(",")),
    ].join("\r\n") + "\r\n",
  },
};
export const DEFAULT_BATCH_FORMAT = "generic_csv";

/** Lines in a stable order, so the same batch always gives the same file (and the same hash). */
const sortLines = (lines: BatchLine[]) => [...lines].sort((a, b) => a.reference.localeCompare(b.reference));

/** The line's reference: the claim reference in letters and digits (banks allow nothing else), and the part. */
const lineReference = (claimRef: string, tranche: 1 | 2) => `${claimRef.replace(/[^A-Z0-9]/gi, "").toUpperCase()}P${tranche}`;

async function render(db: Db, batchId: string, keys: Keys): Promise<{ ref: string; file: string; format: BatchFormat }> {
  const b = (await db.query<{ ref: string; format: string; mode: BatchMode }>("SELECT ref, format, mode FROM payment_batches WHERE id = $1", [batchId])).rows[0];
  if (!b) throw new BatchError("not_found", "Unknown payment batch");
  const items = (await db.query<{ reference: string; amount_paise: string; bank_account_version_id: string; claim_ref: string }>(
    `SELECT i.reference, i.amount_paise, i.bank_account_version_id, c.ref AS claim_ref FROM payment_batch_items i JOIN claims c ON c.id = i.claim_id
      WHERE i.batch_id = $1 ORDER BY i.reference`, [batchId],
  )).rows;
  const lines: BatchLine[] = [];
  for (const i of items) { // the payee as it was in the file (the version), even if the student changed it since
    const v = await bankVersion(db, i.bank_account_version_id, keys);
    lines.push({ reference: i.reference, holderName: v.holderName, accountNumber: v.accountNumber, ifsc: v.ifsc, amountPaise: Number(i.amount_paise), mode: b.mode, narration: `SSDF ${i.claim_ref}` });
  }
  const format = BATCH_FORMATS[b.format]!;
  return { ref: b.ref, file: format.render(sortLines(lines)), format };
}

/**
 * Makes a batch from the selected claims, all or nothing: one claim that cannot be paid now (not ready, bank details,
 * pause, same-account hold, today's limit, already being paid) refuses the batch and says which and why.
 */
export async function exportBatch(
  pool: Pool, p: { sponsorPersonId: string; claimIds: string[]; mode: BatchMode; fromAccount: string; format?: string }, ctx: RequestCtx = {}, now = new Date(), keys: Keys = getKeys(),
): Promise<{ batchId: string; ref: string; items: number; totalPaise: number; fileSha256: string }> {
  const ids = [...new Set(p.claimIds ?? [])];
  const format = p.format ?? DEFAULT_BATCH_FORMAT;
  const fromAccount = p.fromAccount?.trim() ?? "";
  if (ids.length === 0 || ids.length > MAX_BATCH_ITEMS) throw new BatchError("invalid", `Select 1 to ${MAX_BATCH_ITEMS} claims`);
  if (!BATCH_MODES.includes(p.mode)) throw new BatchError("invalid", `mode: one of ${BATCH_MODES.join(", ")}`);
  if (!BATCH_FORMATS[format]) throw new BatchError("invalid", `format: one of ${Object.keys(BATCH_FORMATS).join(", ")}`);
  if (fromAccount.length < 2 || fromAccount.length > 60) throw new BatchError("invalid", "from account: which trust account the batch is paid from");
  try {
    return await withTransaction(pool, async (db) => {
      await db.query("SELECT pg_advisory_xact_lock($1)", [ADVISORY_LOCKS.payments]);
      const items: { claimId: string; tranche: 1 | 2; amountPaise: number; versionId: string; index: string; line: BatchLine }[] = [];
      for (const id of ids) {
        const c = await getClaim(db, id, { lock: true });
        try {
          if (!c || c.status !== "ready_to_pay") throw new PaymentError("not_ready", "It is not waiting to be paid");
          const batch = await openBatchOf(db, c.id);
          if (batch) throw new PaymentError("in_batch", `It is already in payment batch ${batch}`);
          const opened = (await db.query<{ opened_by: string }>("SELECT opened_by FROM payment_openings WHERE claim_id = $1", [c.id])).rows[0];
          if (opened && opened.opened_by !== p.sponsorPersonId) throw new PaymentError("not_ready", "Another sponsor is paying it");
          const payee = await payeeOrThrow(db, c.studentPersonId, now, keys);
          const amountPaise = await reservedFor(db, c.id);
          const index = payeeIndex(payee, keys);
          const sameAccountInBatch = items.filter((i) => i.index === index).length;
          assertGateOpen(await paymentGate(db, { claimId: c.id, payeeIndex: index, amountPaise, sameAccountInBatch }, now));
          const tranche = await trancheFor(db, c);
          const reference = lineReference(c.ref, tranche);
          items.push({ claimId: c.id, tranche, amountPaise, versionId: payee.versionId, index,
            line: { reference, holderName: payee.holderName, accountNumber: payee.accountNumber, ifsc: payee.ifsc, amountPaise, mode: p.mode, narration: `SSDF ${c.ref}` } });
          // "Being paid by" this sponsor, and counted in today's limit for the next claim in the batch.
          await db.query(
            "INSERT INTO payment_openings (claim_id, opened_by, opened_at) VALUES ($1,$2,$3) ON CONFLICT (claim_id) DO UPDATE SET opened_by = EXCLUDED.opened_by, opened_at = EXCLUDED.opened_at",
            [c.id, p.sponsorPersonId, now],
          );
        } catch (e) {
          // Which claim stopped the batch, so the sponsor can take it out and try again.
          if (e instanceof DomainError) { e.extra = { ...e.extra, claimId: id, claim: c?.ref ?? null }; e.message = `${c?.ref ?? "A claim"}: ${e.message}`; }
          throw e;
        }
      }
      const file = BATCH_FORMATS[format]!.render(sortLines(items.map((i) => i.line)));
      const sha = createHash("sha256").update(file).digest("hex");
      const ref = await nextReference(db, "batch", now);
      const batchId = (await db.query<{ id: string }>(
        "INSERT INTO payment_batches (ref, format, mode, from_account, created_by, created_at, file_sha256) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id",
        [ref, format, p.mode, fromAccount, p.sponsorPersonId, now, sha],
      )).rows[0]!.id;
      for (const i of items) {
        await db.query(
          "INSERT INTO payment_batch_items (batch_id, claim_id, tranche_no, amount_paise, bank_account_version_id, payee_index, reference) VALUES ($1,$2,$3,$4,$5,$6,$7)",
          [batchId, i.claimId, i.tranche, i.amountPaise, i.versionId, i.index, i.line.reference],
        );
      }
      await appendAudit(db, { actorPersonId: p.sponsorPersonId, actorRole: "sponsor", action: "batch.exported", entityType: "payment_batch", entityId: batchId, reason: `${ref}: ${items.length} claims, file ${sha}`, ...auditCtx(ctx) }, keys);
      return { batchId, ref, items: items.length, totalPaise: items.reduce((t, i) => t + i.amountPaise, 0), fileSha256: sha };
    });
  } catch (e) {
    await afterRefusal(pool, e, now); // today's limit: the sponsors are told, as for a single payment
    throw e;
  }
}

/** The file to upload in net banking. Holds full account numbers: every download is audited. */
export async function batchFile(pool: Pool, p: { batchId: string; viewer: string }, ctx: RequestCtx = {}, keys: Keys = getKeys()) {
  return withTransaction(pool, async (db) => {
    const out = await render(db, p.batchId, keys);
    await appendAudit(db, { actorPersonId: p.viewer, actorRole: "sponsor", action: "batch.downloaded", entityType: "payment_batch", entityId: p.batchId, reason: out.ref, ...auditCtx(ctx) }, keys);
    return { filename: `${out.ref}.${out.format.fileExtension}`, contentType: out.format.contentType, body: out.file };
  });
}

/** The bank did not pay a line (rejected in net banking, or the batch was never uploaded): the claim is free again. */
export async function cancelBatchItem(pool: Pool, p: { itemId: string; cancelledBy: string; reason: string }, now = new Date(), keys: Keys = getKeys()): Promise<void> {
  const reason = p.reason?.trim() ?? "";
  if (reason.length < 3 || reason.length > 500) throw new BatchError("invalid", "Say why the bank did not pay it (3 to 500 characters)");
  await withTransaction(pool, async (db) => {
    await db.query("SELECT pg_advisory_xact_lock($1)", [ADVISORY_LOCKS.payments]);
    const i = (await db.query<{ claim_id: string; reference: string; status: string }>("SELECT claim_id, reference, status FROM payment_batch_items WHERE id = $1 FOR UPDATE", [p.itemId])).rows[0];
    if (!i) throw new BatchError("not_found", "Unknown batch line");
    if (i.status !== "exported") throw new BatchError("not_exported", `This line is already ${i.status}`);
    await db.query("UPDATE payment_batch_items SET status = 'cancelled', cancelled_by = $2, cancelled_at = $3, cancel_reason = $4 WHERE id = $1", [p.itemId, p.cancelledBy, now, reason]);
    await db.query("DELETE FROM payment_openings WHERE claim_id = $1", [i.claim_id]);
    await appendAudit(db, { actorPersonId: p.cancelledBy, actorRole: "sponsor", action: "batch.line_cancelled", entityType: "payment_batch_item", entityId: p.itemId, reason: `${i.reference}: ${reason}` }, keys);
  });
}

/**
 * For the bank statement import (#64), in its transaction: a debit carrying an exported line's reference and amount,
 * within BATCH_MATCH_DAYS of the file, is that line paid. The payment is recorded with the bank's UTR (paid to the
 * account in the file) and confirmed by the statement. Returns the payment id, or null when no line matches.
 */
export async function recordFromStatement(
  db: Db, l: { id: string; txn_date: string; amount_paise: string | number; reference: string; candidates: string[] }, now = new Date(), keys: Keys = getKeys(),
): Promise<string | null> {
  const i = (await db.query<{ id: string; batch_id: string; claim_id: string; reference: string; amount_paise: string; bank_account_version_id: string; payee_index: string; mode: BatchMode; from_account: string; created_by: string; batch_ref: string }>(
    `SELECT i.id, i.batch_id, i.claim_id, i.reference, i.amount_paise, i.bank_account_version_id, i.payee_index, b.mode, b.from_account, b.created_by, b.ref AS batch_ref
       FROM payment_batch_items i JOIN payment_batches b ON b.id = i.batch_id
      WHERE i.status = 'exported' AND i.reference = ANY($1) AND i.amount_paise = $2
        AND $3::date BETWEEN (b.created_at AT TIME ZONE 'Asia/Kolkata')::date AND (b.created_at AT TIME ZONE 'Asia/Kolkata')::date + ${BATCH_MATCH_DAYS}
      LIMIT 1 FOR UPDATE OF i`, [l.candidates, Number(l.amount_paise), l.txn_date],
  )).rows[0];
  if (!i) return null;
  const c = await getClaim(db, i.claim_id, { lock: true });
  if (!c || c.status !== "ready_to_pay") return null; // left unmatched: the sponsors are alerted and look at it
  // The bank's UTR: the statement's reference column, or a long number in the narration; never our own reference.
  const isIfsc = (u: string) => /^[A-Z]{4}0[A-Z0-9]{6}$/.test(u); // the branch code is in many narrations too
  const utr = [l.reference, ...l.candidates].map(normaliseUtr).find((u) => u !== i.reference && !isIfsc(u) && !utrProblem(u) && /\d{6,}/.test(u))
    ?? `ST${l.id.replace(/-/g, "").slice(0, 20).toUpperCase()}`;
  const { paymentId } = await insertPayment(db, c, {
    payeeVersionId: i.bank_account_version_id, payeeIndex: i.payee_index, amountPaise: Number(i.amount_paise), mode: i.mode, utr, paidOn: l.txn_date,
    fromAccount: i.from_account, screenshotDocumentId: null, paidBy: i.created_by, batchId: i.batch_id,
  }, {}, now, keys);
  await db.query("UPDATE payment_batch_items SET status = 'paid', payment_id = $2 WHERE id = $1", [i.id, paymentId]);
  await confirmPaymentFromStatement(db, { paymentId, statementLineId: l.id }, now, keys);
  return paymentId;
}

export interface Batch {
  id: string; ref: string; format: string; mode: BatchMode; fromAccount: string; createdBy: string; createdAt: Date;
  items: { id: string; claimId: string; claimRef: string; trancheNo: number; amountPaise: number; reference: string; last4: string; status: "exported" | "paid" | "cancelled"; paymentId: string | null }[];
}

/** Sponsors' list of batches, newest first, with each line's state (account numbers only as the last 4 digits). */
export async function listBatches(db: Db, limit = 50): Promise<Batch[]> {
  const batches = (await db.query<{ id: string; ref: string; format: string; mode: BatchMode; from_account: string; created_by: string; created_at: Date }>(
    "SELECT id, ref, format, mode, from_account, created_by, created_at FROM payment_batches ORDER BY created_at DESC LIMIT $1", [Math.min(limit, 200)],
  )).rows;
  const out: Batch[] = [];
  for (const b of batches) {
    const items = (await db.query<{ id: string; claim_id: string; claim_ref: string; tranche_no: number; amount_paise: string; reference: string; last4: string; status: "exported" | "paid" | "cancelled"; payment_id: string | null }>(
      `SELECT i.id, i.claim_id, c.ref AS claim_ref, i.tranche_no, i.amount_paise, i.reference, v.account_last4 AS last4, i.status, i.payment_id
         FROM payment_batch_items i JOIN claims c ON c.id = i.claim_id JOIN bank_account_versions v ON v.id = i.bank_account_version_id
        WHERE i.batch_id = $1 ORDER BY i.reference`, [b.id],
    )).rows;
    out.push({
      id: b.id, ref: b.ref, format: b.format, mode: b.mode, fromAccount: b.from_account, createdBy: b.created_by, createdAt: b.created_at,
      items: items.map((i) => ({ id: i.id, claimId: i.claim_id, claimRef: i.claim_ref, trancheNo: i.tranche_no, amountPaise: Number(i.amount_paise), reference: i.reference, last4: i.last4, status: i.status, paymentId: i.payment_id })),
    });
  }
  return out;
}
