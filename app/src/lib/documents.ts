import type { Pool } from "pg";
import type { Db } from "./db-types";
import { appendAudit, logView } from "./audit";
import { decryptBytes, encryptBytes, getKeys } from "./crypto";
import type { Keys } from "./crypto";
import { DOCUMENT_KINDS } from "./domain";
import type { DocumentKind, ScanStatus } from "./domain";
import { FileError, inspectFile, sha256Hex } from "./file-check";
import type { UploadMime } from "./file-check";
import { dataKey } from "./personal-data";
import type { RequestCtx } from "./request-context";
import { auditCtx } from "./request-context";
import type { Role } from "./permissions";
import { withTransaction } from "./tx";
import { getScanner, recordInfectedRefusal, rescanEach, screenFile } from "./virus-scan";
import type { RescanCount, Scanner } from "./virus-scan";

/**
 * Documents (issue #33, plan sections 11 and 14). Every upload is checked (real type, size), scanned, hashed
 * (SHA-256) and stored as a NEW version: earlier versions are never overwritten. If the scanner is down the file is
 * accepted into quarantine ("checking") and nobody can open it until a later scan passes.
 */
const PURPOSE = "document";

export interface DocumentVersionInfo {
  id: string; documentId: string; version: number; contentType: UploadMime; sizeBytes: number; sha256: string;
  scanStatus: ScanStatus; scannedAt: Date | null; uploadedBy: string; uploadedAt: Date;
}

export interface UploadInput {
  ownerPersonId: string; uploadedBy: string; file: Buffer;
  /** A new document: say what it is and what it belongs to. */
  kind?: DocumentKind; subjectType?: string; subjectId?: string;
  /** Or a new version of one that exists. */
  documentId?: string;
  /**
   * Runs inside the same transaction, before anything is stored. Throw to refuse. A caller uses it to take a lock on whatever
   * the document belongs to and re-check it, so a change to that thing (such as submitting a claim) cannot slip in between.
   */
  guard?: (db: Db) => Promise<void>;
}

export interface Uploaded { documentId: string; versionId: string; version: number; scanStatus: "clean" | "pending"; sha256: string }

interface VRow { id: string; document_id: string; version: number; content_type: UploadMime; size_bytes: number; sha256: string; scan_status: ScanStatus; scanned_at: Date | null; uploaded_by: string; uploaded_at: Date }
const toInfo = (r: VRow): DocumentVersionInfo => ({ id: r.id, documentId: r.document_id, version: r.version, contentType: r.content_type, sizeBytes: r.size_bytes, sha256: r.sha256, scanStatus: r.scan_status, scannedAt: r.scanned_at, uploadedBy: r.uploaded_by, uploadedAt: r.uploaded_at });
const VCOLS = "id, document_id, version, content_type, size_bytes, sha256, scan_status, scanned_at, uploaded_by, uploaded_at";

/**
 * Checks, scans and stores a file. Refuses a wrong type, an empty or oversized file, and an infected one (nothing
 * of an infected file is kept, only a record that it was refused). Returns what was stored.
 */
export async function uploadDocument(
  pool: Pool, i: UploadInput, ctx: RequestCtx = {}, now = new Date(), deps: { scanner?: Scanner } = {}, keys: Keys = getKeys(),
): Promise<Uploaded> {
  if (!i.documentId && !(i.kind && DOCUMENT_KINDS.includes(i.kind) && i.subjectType && i.subjectId)) throw new FileError("not_allowed", "Say what the document is for");
  const info = inspectFile(i.file);
  let scanStatus: "clean" | "pending";
  try { scanStatus = await screenFile(deps.scanner ?? getScanner(), i.file); } // the scan runs before any database transaction is held open
  catch (e) {
    if (e instanceof FileError && e.code === "infected") {
      await recordInfectedRefusal(pool, { source: "document", sha256: info.sha256, actorPersonId: i.uploadedBy, subjectPersonId: i.ownerPersonId, ctx }, keys);
    }
    throw e;
  }
  return withTransaction(pool, async (db) => {
    await i.guard?.(db);
    let documentId = i.documentId;
    if (documentId) {
      // Locking the document row numbers versions one at a time, so two uploads at once get versions 2 and 3.
      const d = (await db.query<{ owner_person_id: string }>("SELECT owner_person_id FROM documents WHERE id = $1 FOR UPDATE", [documentId])).rows[0];
      if (!d) throw new FileError("unknown_document", "We could not find that document", 404);
      if (d.owner_person_id !== i.ownerPersonId) throw new FileError("not_allowed", "That document belongs to someone else", 403);
    } else {
      documentId = (await db.query<{ id: string }>(
        "INSERT INTO documents (owner_person_id, kind, subject_type, subject_id, created_by, created_at) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
        [i.ownerPersonId, i.kind, i.subjectType, i.subjectId, i.uploadedBy, now],
      )).rows[0]!.id;
    }
    const version = ((await db.query<{ v: number | null }>("SELECT max(version) AS v FROM document_versions WHERE document_id = $1", [documentId])).rows[0]!.v ?? 0) + 1;
    const enc = encryptBytes(await dataKey(db, i.ownerPersonId, keys), i.ownerPersonId, PURPOSE, i.file);
    const v = (await db.query<{ id: string }>(
      `INSERT INTO document_versions (document_id, version, content_type, size_bytes, sha256, content_enc, scan_status, scanned_at, uploaded_by, uploaded_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
      [documentId, version, info.mime, info.sizeBytes, info.sha256, enc, scanStatus, scanStatus === "clean" ? now : null, i.uploadedBy, now],
    )).rows[0]!;
    await appendAudit(db, { actorPersonId: i.uploadedBy, action: version === 1 ? "document.uploaded" : "document.new_version", entityType: "document", entityId: documentId, subjectPersonId: i.ownerPersonId, reason: `v${version} ${scanStatus} ${info.sha256}`, ...auditCtx(ctx) }, keys);
    return { documentId: documentId!, versionId: v.id, version, scanStatus, sha256: info.sha256 };
  });
}

/** Every version of a document, newest first: who uploaded, when, the fingerprint, and whether it is still being checked. */
export async function listVersions(db: Db, documentId: string): Promise<DocumentVersionInfo[]> {
  return (await db.query<VRow>(`SELECT ${VCOLS} FROM document_versions WHERE document_id = $1 ORDER BY version DESC`, [documentId])).rows.map(toInfo);
}

/** The documents that belong to something (for example one claim), each with its newest version. */
export async function documentsFor(db: Db, subjectType: string, subjectId: string): Promise<(DocumentVersionInfo & { kind: DocumentKind })[]> {
  const { rows } = await db.query<VRow & { kind: DocumentKind }>(
    `SELECT DISTINCT ON (d.id) d.kind, v.id, v.document_id, v.version, v.content_type, v.size_bytes, v.sha256, v.scan_status, v.scanned_at, v.uploaded_by, v.uploaded_at
     FROM documents d JOIN document_versions v ON v.document_id = d.id WHERE d.subject_type = $1 AND d.subject_id = $2 ORDER BY d.id, v.version DESC`, [subjectType, subjectId]);
  return rows.map((r) => ({ ...toInfo(r), kind: r.kind }));
}

export interface Viewer { personId: string; roles: Role[] }

/**
 * Opens one version. Only after the scan has passed; a file in quarantine ("checking") is refused to everyone, the
 * owner included. The caller says who may open this kind of document; the file is checked against its fingerprint
 * and every opening is written to the audit log.
 */
export async function readDocumentVersion(
  pool: Pool, p: { versionId: string; viewer: Viewer; allowedRoles: readonly Role[]; allowOwner?: boolean }, ctx: RequestCtx = {}, keys: Keys = getKeys(),
): Promise<{ bytes: Buffer; contentType: UploadMime; sha256: string; version: number }> {
  return withTransaction(pool, async (db) => {
    const r = (await db.query<VRow & { content_enc: Buffer | null; owner_person_id: string; purged_at: Date | null }>(
      `SELECT v.${VCOLS.replaceAll(", ", ", v.")}, v.content_enc, v.purged_at, d.owner_person_id FROM document_versions v JOIN documents d ON d.id = v.document_id WHERE v.id = $1`, [p.versionId],
    )).rows[0];
    if (!r) throw new FileError("unknown_document", "We could not find that document", 404);
    const grantingRole = p.viewer.roles.find((role) => p.allowedRoles.includes(role));
    const isOwner = Boolean(p.allowOwner) && r.owner_person_id === p.viewer.personId;
    if (!grantingRole && !isOwner) throw new FileError("not_allowed", "You may not open this document", 403);
    if (r.scan_status === "pending") throw new FileError("not_scanned", "This file is still being checked. Try again in a few minutes.", 409);
    // Removed once its keeping period passed (retention, #82): the record stays, the file does not.
    if (r.purged_at) throw new FileError("removed", "This file was removed after the period it is kept for.", 410);
    if (r.scan_status === "infected" || !r.content_enc) throw new FileError("infected", "This file was blocked by the virus check.", 410);
    const bytes = decryptBytes(await dataKey(db, r.owner_person_id, keys), r.owner_person_id, PURPOSE, r.content_enc);
    if (sha256Hex(bytes) !== r.sha256) throw new FileError("corrupt", "This file does not match its fingerprint and cannot be shown", 500);
    await logView(db, { actorPersonId: p.viewer.personId, actorRole: grantingRole ?? "student", entityType: "document", entityId: r.document_id, subjectPersonId: r.owner_person_id, ...(ctx.requestId ? { requestId: ctx.requestId } : {}), ...(ctx.ip ? { ip: ctx.ip } : {}), ...(ctx.device ? { device: ctx.device } : {}) }, keys);
    return { bytes, contentType: r.content_type, sha256: r.sha256, version: r.version };
  });
}

/**
 * Scans everything left in quarantine (the scanner was down when it arrived). A clean file becomes openable; an
 * infected one is wiped and recorded.
 */
export async function rescanPending(pool: Pool, deps: { scanner?: Scanner } = {}, now = new Date(), keys: Keys = getKeys(), limit = 50): Promise<RescanCount> {
  const { rows } = await pool.query<{ id: string; document_id: string; owner_person_id: string; content_enc: Buffer; sha256: string }>(
    // Files of erased people (their key is gone) can never be read or scanned, so they are left out; otherwise they would
    // fill the batch every time and block everything behind them.
    `SELECT v.id, v.document_id, d.owner_person_id, v.content_enc, v.sha256 FROM document_versions v JOIN documents d ON d.id = v.document_id
       JOIN person_keys pk ON pk.person_id = d.owner_person_id AND pk.wrapped_key IS NOT NULL
      WHERE v.scan_status = 'pending' AND v.content_enc IS NOT NULL ORDER BY v.uploaded_at LIMIT $1`, [limit]);
  return rescanEach(rows, deps.scanner ?? getScanner(),
    async (r) => decryptBytes(await dataKey(pool, r.owner_person_id, keys), r.owner_person_id, PURPOSE, r.content_enc),
    (r, result) => withTransaction(pool, async (db) => {
      const clean = result === "clean";
      const done = await db.query(
        clean ? "UPDATE document_versions SET scan_status = 'clean', scanned_at = $2 WHERE id = $1 AND scan_status = 'pending'"
              : "UPDATE document_versions SET scan_status = 'infected', scanned_at = $2, content_enc = NULL WHERE id = $1 AND scan_status = 'pending'", [r.id, now]);
      // Another worker may have got there first: record the result only once.
      if (done.rowCount) await appendAudit(db, { action: clean ? "document.scan_passed" : "document.scan_infected", entityType: "document", entityId: r.document_id, reason: r.sha256 }, keys);
    }));
}
