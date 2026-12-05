import { devKeys } from "../dev-keys";
import { Pool } from "pg";
import type { Keys } from "../crypto";

import { HOUR_MS, MINUTE_MS } from "../time";

export const testKeys: Keys = { ...devKeys };
/** Short name for the test keys, used in nearly every call. */
export const k = testKeys;
/** A password that passes the strength rules, for test accounts. */
export const PASSWORD = "correct horse battery staple";
/** Dates for tests: `z("2026-06-01T00:00:00Z")`, and a moment some minutes or hours after another. */
export const z = (s: string) => new Date(s);
export const mins = (d: Date, m: number) => new Date(d.getTime() + m * MINUTE_MS);
export const hours = (d: Date, h: number) => new Date(d.getTime() + h * HOUR_MS);

/** DB tests run only when a test database is configured (CI and local `migrate` first). */
export const hasDb = Boolean(process.env.DATABASE_URL) && process.env.APP_ENV === "test";

export function testPool(): Pool {
  return new Pool({ connectionString: process.env.DATABASE_URL, max: 20 });
}

let n = 0;
/** A student ID that is unique per test run. */
export const uid = () => `RL${Date.now().toString(36)}${n++}`.toUpperCase();
