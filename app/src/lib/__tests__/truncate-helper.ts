import type { Pool } from "pg";
import { expect } from "vitest";

/**
 * TRUNCATE skips row triggers, so a write-once table needs its own statement guard. Checks both that the table has
 * one, and that emptying it (with everything that points at it) is refused by a guard (integrity_constraint_violation).
 * CASCADE is used because a table other tables refer to cannot be truncated alone: Postgres would refuse before any
 * guard runs, which proves nothing about the guard. Tried in a transaction that is rolled back, so nothing is lost.
 */
export async function expectTruncateRefused(db: Pool, table: string): Promise<void> {
  const guards = await db.query(
    "SELECT 1 FROM pg_trigger WHERE tgrelid = $1::regclass AND NOT tgisinternal AND (tgtype & 32) <> 0", [table], // 32 = TRUNCATE
  );
  expect(guards.rows.length, `${table} has a TRUNCATE guard`).toBeGreaterThan(0);
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    await expect(client.query(`TRUNCATE ${table} CASCADE`), table).rejects.toMatchObject({ code: "23000" });
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    client.release();
  }
}
