import { recordError } from "./monitoring";
import type { Pool } from "pg";
import { DAY_MS, IST_OFFSET_MS, MINUTE_MS, istWeekday, startOfIstDay } from "./time";

/**
 * Scheduled jobs (issue #27). A job is a function that does "everything that is due as of now", so
 * running it twice changes nothing the second time. The runner records one row per job and schedule slot:
 *   - a slot is never run twice, even with several runners at once;
 *   - after downtime, missed slots run once (default) or one by one, and skipped slots stay visible;
 *   - a failed run is retried on the next pass, a crashed run is picked up again after a timeout.
 * Schedules are on the Indian clock. Run the loop in the worker (scripts/worker.ts) or once from cron.
 */
export type Schedule =
  | { kind: "every"; minutes: number }
  | { kind: "daily"; at: string } // "HH:MM" India time
  | { kind: "weekly"; day: number; at: string } // day 0 = Sunday
  | { kind: "monthly"; day: number; at: string }; // day of the month, 1 to 28 (every month has it)

export const every = (minutes: number): Schedule => ({ kind: "every", minutes });
export const dailyAt = (at: string): Schedule => ({ kind: "daily", at });
export const weeklyOn = (day: number, at: string): Schedule => ({ kind: "weekly", day, at });
/** The last day of the month a monthly job may run on: every month has a 28th. */
export const MONTHLY_LAST_DAY = 28;
export function monthlyOn(day: number, at: string): Schedule {
  if (!Number.isInteger(day) || day < 1 || day > MONTHLY_LAST_DAY) throw new Error(`Bad day of the month ${day}, use 1 to ${MONTHLY_LAST_DAY}`);
  hm(at);
  return { kind: "monthly", day, at };
}

const hm = (at: string): number => {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(at);
  if (!m) throw new Error(`Bad time "${at}", use HH:MM`);
  return (Number(m[1]) * 60 + Number(m[2])) * MINUTE_MS;
};

/** The latest slot boundary at or before `now`. */
export function latestSlot(s: Schedule, now: Date): Date {
  if (s.kind === "every") {
    const step = s.minutes * MINUTE_MS;
    return new Date(Math.floor(now.getTime() / step) * step);
  }
  if (s.kind === "daily") {
    const slot = new Date(startOfIstDay(now).getTime() + hm(s.at));
    return slot > now ? new Date(slot.getTime() - DAY_MS) : slot;
  }
  if (s.kind === "monthly") {
    const ist = new Date(now.getTime() + IST_OFFSET_MS);
    const at = (y: number, m: number) => new Date(Date.UTC(y, m, s.day) - IST_OFFSET_MS + hm(s.at));
    const slot = at(ist.getUTCFullYear(), ist.getUTCMonth());
    return slot > now ? at(ist.getUTCFullYear(), ist.getUTCMonth() - 1) : slot;
  }
  let slot = new Date(startOfIstDay(now).getTime() + hm(s.at));
  if (slot > now) slot = new Date(slot.getTime() - DAY_MS);
  const back = (istWeekday(slot) - s.day + 7) % 7;
  return new Date(slot.getTime() - back * DAY_MS);
}

const previousSlot = (s: Schedule, slot: Date): Date =>
  s.kind === "every" ? new Date(slot.getTime() - s.minutes * MINUTE_MS) : latestSlot(s, new Date(slot.getTime() - 1));

/** Slots after `after` (exclusive) up to now, oldest first, at most `max` of the most recent ones. */
export function slotsAfter(s: Schedule, after: Date, now: Date, max = 1000): Date[] {
  const out: Date[] = [];
  for (let slot = latestSlot(s, now); slot > after && out.length < max; slot = previousSlot(s, slot)) out.unshift(slot);
  return out;
}

export interface JobContext { pool: Pool; now: Date; slot: Date }
export interface JobDef {
  name: string;
  schedule: Schedule;
  /** "once": after downtime run one time for the latest slot. "each": run every missed slot (up to maxCatchUp). */
  catchUp?: "once" | "each";
  maxCatchUp?: number;
  /** A run that has been "running" longer than this is assumed to have crashed and may be taken again. */
  timeoutMs?: number;
  maxAttempts?: number;
  run(ctx: JobContext): Promise<Record<string, unknown> | void>;
}

export interface RunReport { job: string; slot: Date; status: "succeeded" | "failed" | "skipped"; attempts?: number; result?: unknown; error?: string }

const clip = (e: unknown) => String(e instanceof Error ? e.message : e).slice(0, 500);

export async function runDueJobs(pool: Pool, jobs: readonly JobDef[], now = new Date()): Promise<RunReport[]> {
  const reports: RunReport[] = [];
  for (const job of jobs) {
    const maxAttempts = job.maxAttempts ?? 5;
    const timeoutMs = job.timeoutMs ?? 10 * MINUTE_MS;
    const last = (await pool.query<{ slot_at: Date }>("SELECT max(slot_at) AS slot_at FROM job_runs WHERE job = $1", [job.name])).rows[0]?.slot_at ?? null;

    // new slots: only the latest the very first time (no back-filling history)
    const latest = latestSlot(job.schedule, now);
    let due = last ? slotsAfter(job.schedule, last, now, job.maxCatchUp ?? 100) : [latest];
    if ((job.catchUp ?? "once") === "once" && due.length > 1) {
      for (const missed of due.slice(0, -1)) {
        await pool.query("INSERT INTO job_runs (job, slot_at, status, started_at, finished_at) VALUES ($1,$2,'skipped',$3,$3) ON CONFLICT DO NOTHING", [job.name, missed, now]);
        reports.push({ job: job.name, slot: missed, status: "skipped" });
      }
      due = due.slice(-1);
    }
    // slots to try again: failed (with attempts left) or abandoned mid-run
    const retry = (await pool.query<{ slot_at: Date }>(
      "SELECT slot_at FROM job_runs WHERE job = $1 AND ((status = 'failed' AND attempts < $2) OR (status = 'running' AND started_at < $3)) ORDER BY slot_at",
      [job.name, maxAttempts, new Date(now.getTime() - timeoutMs)],
    )).rows.map((r) => r.slot_at);

    for (const slot of [...retry, ...due.filter((d) => !retry.some((r) => r.getTime() === d.getTime()))]) {
      // Claim the slot. Only one runner wins; a succeeded or running slot is left alone.
      const claim = await pool.query(
        `INSERT INTO job_runs (job, slot_at, status, attempts, started_at) VALUES ($1,$2,'running',1,$3)
         ON CONFLICT (job, slot_at) DO UPDATE SET status = 'running', attempts = job_runs.attempts + 1, started_at = $3, finished_at = NULL, error = NULL
           WHERE (job_runs.status = 'failed' AND job_runs.attempts < $4) OR (job_runs.status = 'running' AND job_runs.started_at < $5)
         RETURNING attempts`,
        [job.name, slot, now, maxAttempts, new Date(now.getTime() - timeoutMs)],
      );
      if (claim.rows.length === 0) continue;
      const attempts = claim.rows[0].attempts as number;
      try {
        const result = (await job.run({ pool, now, slot })) ?? {};
        await pool.query("UPDATE job_runs SET status = 'succeeded', finished_at = $3, result = $4 WHERE job = $1 AND slot_at = $2", [job.name, slot, new Date(), JSON.stringify(result)]);
        reports.push({ job: job.name, slot, status: "succeeded", attempts, result });
      } catch (e) {
        await pool.query("UPDATE job_runs SET status = 'failed', finished_at = $3, error = $4 WHERE job = $1 AND slot_at = $2", [job.name, slot, new Date(), clip(e)]);
        // Counted for the error-rate alert too (monitoring.ts); a failure to count is not a second job failure.
        await recordError(pool, { source: "job", location: job.name, error: e }).catch(() => undefined);
        reports.push({ job: job.name, slot, status: "failed", attempts, error: clip(e) });
      }
    }
  }
  return reports;
}

