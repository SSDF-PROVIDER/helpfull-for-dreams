import { createHash } from "node:crypto";
import type { Db } from "./db-types";
import { encryptValue, getKeys, unwrapKey } from "./crypto";
import type { Keys } from "./crypto";
import { KeyDestroyedError } from "./personal-data";

/**
 * Write-once, hash-chained audit log (plan sections 9 and 11).
 *
 * - Call appendAudit inside the same transaction as the write it describes, so
 *   the change and its audit row commit together or not at all.
 * - Personal values are stored only as ciphertext under the subject person's key.
 *   The hash covers that ciphertext, so destroying a key keeps the chain valid.
 * - The database refuses UPDATE, DELETE and TRUNCATE on the table.
 */
export interface AuditInput {
  actorPersonId?: string | null;
  actorRole?: string | null;
  action: string;
  entityType: string;
  entityId: string;
  /** Whose personal data the change concerns. Required when `changes` is given. */
  subjectPersonId?: string | null;
  /** Field name → before/after values. Values are encrypted before storage. */
  changes?: Record<string, { before?: unknown; after?: unknown }>;
  reason?: string | null;
  ip?: string | null;
  device?: string | null;
  requestId?: string | null;
}

export const GENESIS_HASH = "0".repeat(64);
const CHAIN_LOCK_ID = 7_2024_001; // arbitrary constant for pg_advisory_xact_lock

interface HashedFields {
  seq: number;
  occurredMs: number;
  actorPersonId: string | null;
  actorRole: string | null;
  action: string;
  entityType: string;
  entityId: string;
  subjectPersonId: string | null;
  fieldNames: string[];
  changesEnc: Record<string, string>;
  reason: string | null;
  ip: string | null;
  device: string | null;
  requestId: string | null;
}

export function computeHash(prevHash: string, f: HashedFields): string {
  const changes = Object.keys(f.changesEnc)
    .sort()
    .map((k) => [k, f.changesEnc[k]]);
  const canonical = JSON.stringify([
    f.seq, f.occurredMs, f.actorPersonId, f.actorRole, f.action, f.entityType, f.entityId,
    f.subjectPersonId, f.fieldNames, changes, f.reason, f.ip, f.device, f.requestId,
  ]);
  return createHash("sha256").update(prevHash).update("\n").update(canonical).digest("hex");
}

async function subjectKey(db: Db, personId: string, keys: Keys): Promise<Buffer> {
  const { rows } = await db.query<{ wrapped_key: Buffer | null }>(
    "SELECT wrapped_key FROM person_keys WHERE person_id = $1",
    [personId],
  );
  if (rows.length === 0) throw new Error(`Unknown person ${personId}`);
  if (rows[0]!.wrapped_key === null) throw new KeyDestroyedError(personId);
  return unwrapKey(keys.master, rows[0]!.wrapped_key, personId);
}

export async function appendAudit(db: Db, input: AuditInput, keys: Keys = getKeys()): Promise<{ seq: number; hash: string }> {
  const changes = input.changes ?? {};
  const fieldNames = Object.keys(changes).sort();
  const changesEnc: Record<string, string> = {};
  if (fieldNames.length > 0) {
    if (!input.subjectPersonId) throw new Error("subjectPersonId is required when audit changes are given");
    const dek = await subjectKey(db, input.subjectPersonId, keys);
    for (const f of fieldNames) {
      changesEnc[f] = encryptValue(dek, input.subjectPersonId, `audit:${f}`, JSON.stringify(changes[f]));
    }
  }

  // One writer at a time, so the chain has no forks. Released when the transaction ends.
  await db.query("SELECT pg_advisory_xact_lock($1)", [CHAIN_LOCK_ID]);
  const last = await db.query<{ seq: string; hash: string }>(
    "SELECT seq, hash FROM audit_events ORDER BY seq DESC LIMIT 1",
  );
  const prevHash = last.rows[0]?.hash ?? GENESIS_HASH;
  const seq = last.rows[0] ? Number(last.rows[0].seq) + 1 : 1;
  const occurredMs = Date.now();

  const fields: HashedFields = {
    seq,
    occurredMs,
    actorPersonId: input.actorPersonId ?? null,
    actorRole: input.actorRole ?? null,
    action: input.action,
    entityType: input.entityType,
    entityId: input.entityId,
    subjectPersonId: input.subjectPersonId ?? null,
    fieldNames,
    changesEnc,
    reason: input.reason ?? null,
    ip: input.ip ?? null,
    device: input.device ?? null,
    requestId: input.requestId ?? null,
  };
  const hash = computeHash(prevHash, fields);

  await db.query(
    `INSERT INTO audit_events
       (seq, occurred_at, actor_person_id, actor_role, action, entity_type, entity_id, subject_person_id,
        field_names, changes_enc, reason, ip, device, request_id, prev_hash, hash)
     VALUES ($1, to_timestamp($2::double precision / 1000), $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)`,
    [seq, occurredMs, fields.actorPersonId, fields.actorRole, fields.action, fields.entityType, fields.entityId,
     fields.subjectPersonId, fieldNames, JSON.stringify(changesEnc), fields.reason, fields.ip, fields.device,
     fields.requestId, prevHash, hash],
  );
  return { seq, hash };
}

/** An approver (or anyone) viewing a student or document is itself an audit event. */
export function logView(
  db: Db,
  v: { actorPersonId: string; actorRole: string; entityType: "student" | "document"; entityId: string; subjectPersonId?: string; requestId?: string; ip?: string; device?: string },
  keys?: Keys,
) {
  return appendAudit(db, { ...v, action: "view" }, keys);
}

export type ChainResult = { ok: true; count: number } | { ok: false; brokenAtSeq: number; reason: string };

/** Recomputes the whole chain. Any edited, removed or reordered row is detected. */
export async function verifyChain(db: Db): Promise<ChainResult> {
  const { rows } = await db.query<{
    seq: string; occurred_ms: string; actor_person_id: string | null; actor_role: string | null; action: string;
    entity_type: string; entity_id: string; subject_person_id: string | null; field_names: string[];
    changes_enc: Record<string, string>; reason: string | null; ip: string | null; device: string | null;
    request_id: string | null; prev_hash: string; hash: string;
  }>(
    `SELECT seq, (extract(epoch from occurred_at) * 1000)::bigint AS occurred_ms, actor_person_id, actor_role,
            action, entity_type, entity_id, subject_person_id, field_names, changes_enc, reason, ip, device,
            request_id, prev_hash, hash
       FROM audit_events ORDER BY seq`,
  );
  let expectedSeq = 1;
  let prev = GENESIS_HASH;
  for (const r of rows) {
    const seq = Number(r.seq);
    if (seq !== expectedSeq) return { ok: false, brokenAtSeq: expectedSeq, reason: "missing row" };
    if (r.prev_hash !== prev) return { ok: false, brokenAtSeq: seq, reason: "previous hash does not match" };
    const recomputed = computeHash(prev, {
      seq, occurredMs: Number(r.occurred_ms), actorPersonId: r.actor_person_id, actorRole: r.actor_role,
      action: r.action, entityType: r.entity_type, entityId: r.entity_id, subjectPersonId: r.subject_person_id,
      fieldNames: r.field_names, changesEnc: r.changes_enc, reason: r.reason, ip: r.ip, device: r.device,
      requestId: r.request_id,
    });
    if (recomputed !== r.hash) return { ok: false, brokenAtSeq: seq, reason: "row was modified" };
    prev = r.hash;
    expectedSeq++;
  }
  return { ok: true, count: rows.length };
}
