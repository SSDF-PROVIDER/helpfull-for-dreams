import type { Db } from "./db-types";
import { RATE } from "./limits";

/** Sliding-window limit. Returns false (and records nothing) when the key has used up its allowance. */
export async function allow(db: Db, key: string, limit: number, windowMs: number, now = new Date()): Promise<boolean> {
  const since = new Date(now.getTime() - windowMs);
  const { rows } = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM rate_events WHERE key = $1 AND at > $2", [key, since]);
  if ((rows[0]?.n ?? 0) >= limit) return false;
  await db.query("INSERT INTO rate_events (key, at) VALUES ($1, $2)", [key, now]);
  return true;
}

/** One of the named limits in limits.ts, for a subject (an address or a person). */
export const allowRate = (db: Db, name: keyof typeof RATE, subject: string, now = new Date()): Promise<boolean> =>
  allow(db, `${name}:${subject}`, RATE[name].limit, RATE[name].windowMs, now);

/** The subject to limit when a request has no address we can see. */
export const ipSubject = (ctx: { ip?: string | null }): string => ctx.ip ?? "unknown";
