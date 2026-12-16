import type { Pool } from "pg";
import type { Db } from "./db-types";
import { withTransaction } from "./tx";
import { blindIndex, decryptValue, encryptValue, getKeys, newDataKey, unwrapKey, wrapKey } from "./crypto";
import type { Keys } from "./crypto";

/** Raised when a person's key was destroyed (erasure): their data can no longer be read. */
export class KeyDestroyedError extends Error {
  constructor(personId: string) {
    super(`Data key for person ${personId} was destroyed`);
    this.name = "KeyDestroyedError";
  }
}

export async function createPerson(db: Db, keys: Keys = getKeys()): Promise<string> {
  const { rows } = await db.query<{ id: string }>("INSERT INTO persons DEFAULT VALUES RETURNING id");
  const id = rows[0]!.id;
  await db.query("INSERT INTO person_keys (person_id, wrapped_key) VALUES ($1, $2)", [
    id,
    wrapKey(keys.master, newDataKey(), id),
  ]);
  return id;
}

export async function dataKey(db: Db, personId: string, keys: Keys): Promise<Buffer> {
  const { rows } = await db.query<{ wrapped_key: Buffer | null }>(
    "SELECT wrapped_key FROM person_keys WHERE person_id = $1",
    [personId],
  );
  if (rows.length === 0) throw new Error(`Unknown person ${personId}`);
  if (rows[0]!.wrapped_key === null) throw new KeyDestroyedError(personId);
  return unwrapKey(keys.master, rows[0]!.wrapped_key, personId);
}

/** Stores one personal value. Pass `lookup: true` when it must be searchable (for example a student ID). */
export async function setField(
  db: Db,
  personId: string,
  field: string,
  value: string,
  opts: { lookup?: boolean } = {},
  keys: Keys = getKeys(),
): Promise<void> {
  const dek = await dataKey(db, personId, keys);
  await db.query(
    `INSERT INTO personal_data (person_id, field, ciphertext, lookup_hash)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (person_id, field)
     DO UPDATE SET ciphertext = EXCLUDED.ciphertext, lookup_hash = EXCLUDED.lookup_hash, updated_at = now()`,
    [
      personId,
      field,
      encryptValue(dek, personId, field, value),
      opts.lookup ? blindIndex(keys.index, field, value) : null,
    ],
  );
}

export async function getField(db: Db, personId: string, field: string, keys: Keys = getKeys()): Promise<string | null> {
  // Check the key first so an erased person gives an explicit error, not an empty answer.
  const dek = await dataKey(db, personId, keys);
  const { rows } = await db.query<{ ciphertext: string }>(
    "SELECT ciphertext FROM personal_data WHERE person_id = $1 AND field = $2",
    [personId, field],
  );
  if (rows.length === 0) return null;
  return decryptValue(dek, personId, field, rows[0]!.ciphertext);
}

export async function getFields(
  db: Db,
  personId: string,
  fields: string[],
  keys: Keys = getKeys(),
): Promise<Record<string, string | null>> {
  const dek = await dataKey(db, personId, keys);
  const { rows } = await db.query<{ field: string; ciphertext: string }>(
    "SELECT field, ciphertext FROM personal_data WHERE person_id = $1 AND field = ANY($2)",
    [personId, fields],
  );
  const out: Record<string, string | null> = Object.fromEntries(fields.map((f) => [f, null]));
  for (const r of rows) out[r.field] = decryptValue(dek, personId, r.field, r.ciphertext);
  return out;
}

/**
 * A person's name for staff screens: their name, "Erased person" once their key is destroyed, or the start of their id when
 * no name is on record. Other errors are thrown.
 */
export async function displayName(db: Db, personId: string, keys: Keys = getKeys()): Promise<string> {
  try {
    return (await getFields(db, personId, ["name"], keys)).name ?? `Person ${personId.slice(0, 8)}`;
  } catch (e) {
    if (e instanceof KeyDestroyedError) return "Erased person";
    throw e;
  }
}

/** Finds the person who has this value in a searchable field, or null. */
export async function findPersonByLookup(
  db: Db,
  field: string,
  value: string,
  keys: Keys = getKeys(),
): Promise<string | null> {
  const { rows } = await db.query<{ person_id: string }>(
    "SELECT person_id FROM personal_data WHERE field = $1 AND lookup_hash = $2 LIMIT 1",
    [field, blindIndex(keys.index, field, value)],
  );
  return rows[0]?.person_id ?? null;
}

/**
 * Crypto-shredding: destroys the person's key and removes their stored values.
 * Audit rows keep only ciphertext, which can no longer be decrypted, and the
 * hash chain stays valid. (Retention rules decide when this is allowed: Phase 6.)
 */
export async function destroyPersonData(db: Db | Pool, personId: string): Promise<void> {
  // The permission flag lasts only for one transaction, so erasure always runs in its own (or the caller's).
  const run = async (tx: Db) => {
    await tx.query("SELECT set_config('app.allow_contact_write', 'on', true)"); // erasure may remove protected contact fields
    await tx.query("DELETE FROM personal_data WHERE person_id = $1", [personId]);
    await tx.query("UPDATE person_keys SET wrapped_key = NULL, destroyed_at = now() WHERE person_id = $1", [personId]);
    await tx.query("UPDATE fallback_applications SET card_look = NULL WHERE person_id = $1", [personId]); // the only trace of a picture that is not encrypted
  };
  // A transaction's client has release(); the pool does not (both have connect(), so that cannot tell them apart).
  if ("release" in db) await run(db);
  else await withTransaction(db as Pool, run);
}
