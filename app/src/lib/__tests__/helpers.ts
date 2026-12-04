import { Pool } from "pg";
import type { Keys } from "../crypto";

export const testKeys: Keys = { master: Buffer.alloc(32, 1), index: Buffer.alloc(32, 2) };

/** DB tests run only when a test database is configured (CI and local `migrate` first). */
export const hasDb = Boolean(process.env.DATABASE_URL) && process.env.APP_ENV === "test";

export function testPool(): Pool {
  return new Pool({ connectionString: process.env.DATABASE_URL, max: 20 });
}

let n = 0;
/** A student ID that is unique per test run. */
export const uid = () => `RL${Date.now().toString(36)}${n++}`.toUpperCase();
