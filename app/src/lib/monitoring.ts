import { createHash } from "node:crypto";
import { statfs } from "node:fs/promises";
import type { Pool } from "pg";
import type { Db } from "./db-types";
import { rupeesText } from "./money";
import { notifyRole } from "./notifications";
import { currentRuleSet } from "./settings";
import { DAY_MS, HOUR_MS, MINUTE_MS, istDate } from "./time";

/**
 * Monitoring and alerts (issue #80, plan section 15).
 *
 * | Alert                                 | Who      | Where                                                            |
 * |---------------------------------------|----------|------------------------------------------------------------------|
 * | Payment unconfirmed > 3 days          | sponsors | payments.ts, job `unconfirmed-payments-alert` (#62)              |
 * | Low pool                              | sponsors | funds.ts, job `low-pool-alert` (#73)                             |
 * | Reconciliation mismatch               | sponsors | statements.ts: payments pause, "payments paused" (#64)           |
 * | Unmatched debit on the statement      | sponsors | statements.ts, at once (#64)                                     |
 * | Statement lines unmatched for N days  | sponsors | here, daily (rule `unmatched_line_alert_days`)                   |
 * | Server error rate                     | owners   | here: errors recorded by instrumentation.ts, checked every 15 min |
 * | A scheduled job keeps failing         | owners   | here, every 15 min                                               |
 * | Disk space low                        | owners   | here, every 15 min                                               |
 * | Downtime, stopped job worker          | outside  | an uptime monitor calls /api/health and /api/health/worker        |
 *
 * Backup failures are alerted with the backups themselves (#81). Each alert is sent once per thing it is about (a job run,
 * an hour of errors, a day of low disk), so a problem that lasts does not flood anyone.
 */

/** Errors in one hour at or above which owners are told. */
export const ERRORS_PER_HOUR_ALERT = 20;
/** A job run that has failed this many times is reported (the runner keeps retrying up to its own limit). */
export const JOB_FAILURES_ALERT = 3;
/** Free disk below this share is reported. */
export const DISK_FREE_ALERT_PCT = 15;
/** The worker is taken to have stopped when no job has started for this long (the dispatcher runs every minute). */
export const WORKER_STALE_MS = 10 * MINUTE_MS;
/** How far back failed job runs are looked at (older ones were reported already, or are history). */
const JOB_LOOKBACK_MS = DAY_MS;

export type ErrorSource = "request" | "render" | "action" | "job";

/** Records one server error without its message (which may carry personal data): where, its type, and a fingerprint. */
export async function recordError(db: Db, p: { source: ErrorSource; location: string; error: unknown }, now = new Date()): Promise<void> {
  const e = p.error instanceof Error ? p.error : new Error(String(p.error));
  const fingerprint = createHash("sha256").update(`${e.name}\n${e.message}`).digest("hex").slice(0, 16);
  const location = p.location.split("?")[0]!.slice(0, 200) || "unknown";
  await db.query("INSERT INTO error_events (occurred_at, source, location, error_type, fingerprint) VALUES ($1, $2, $3, $4, $5)",
    [now, p.source, location, (e.name || "Error").slice(0, 100), fingerprint]);
}

export interface DiskUsage { freeBytes: number; totalBytes: number }
/** Free space on the disk holding `path` (the server's own disk unless MONITOR_DISK_PATH says otherwise). */
export async function diskUsage(path = process.env.MONITOR_DISK_PATH || "/"): Promise<DiskUsage> {
  const s = await statfs(path);
  return { freeBytes: Number(s.bavail) * Number(s.bsize), totalBytes: Number(s.blocks) * Number(s.bsize) };
}

export interface MonitorReport { errors: number; failingJobs: number; diskFreePct: number | null; alerts: string[] }

/** The 15-minute check for owners: error rate, failing jobs, disk. */
export async function runMonitoring(pool: Pool, now = new Date(), deps: { disk?: () => Promise<DiskUsage> } = {}): Promise<MonitorReport> {
  const alerts: string[] = [];

  // Errors in the last hour; the alert is sent once per hour of the clock.
  const since = new Date(now.getTime() - HOUR_MS);
  const errs = (await pool.query<{ location: string; n: string }>(
    "SELECT location, count(*) AS n FROM error_events WHERE occurred_at > $1 AND occurred_at <= $2 GROUP BY location ORDER BY count(*) DESC", [since, now])).rows;
  const errors = errs.reduce((s, r) => s + Number(r.n), 0);
  if (errors >= ERRORS_PER_HOUR_ALERT) {
    const where = errs.slice(0, 3).map((r) => `${r.location} (${r.n})`).join(", ");
    await notifyRole(pool, "owner", { template: "ops.errors", vars: { count: String(errors), threshold: String(ERRORS_PER_HOUR_ALERT), where }, dedupeKey: `ops.errors:${now.toISOString().slice(0, 13)}` }, now);
    alerts.push("errors");
  }

  // Job runs that have failed again and again (one alert per run).
  const failing = (await pool.query<{ job: string; slot_at: Date; attempts: number; error: string | null }>(
    "SELECT job, slot_at, attempts, error FROM job_runs WHERE status = 'failed' AND attempts >= $1 AND started_at > $2 ORDER BY started_at",
    [JOB_FAILURES_ALERT, new Date(now.getTime() - JOB_LOOKBACK_MS)])).rows;
  for (const j of failing) {
    await notifyRole(pool, "owner", { template: "ops.job_failed", vars: { job: j.job, attempts: String(j.attempts), slot: j.slot_at.toISOString().slice(0, 16).replace("T", " "), error: (j.error ?? "unknown").slice(0, 200) },
      dedupeKey: `ops.job_failed:${j.job}:${j.slot_at.toISOString()}` }, now);
  }
  if (failing.length) alerts.push("jobs");

  // Disk: once a day while it stays low. A disk that cannot be read is reported as a job failure (the job throws).
  const disk = await (deps.disk ?? diskUsage)();
  const diskFreePct = disk.totalBytes > 0 ? Math.floor((disk.freeBytes / disk.totalBytes) * 100) : null;
  if (diskFreePct !== null && diskFreePct < DISK_FREE_ALERT_PCT) {
    await notifyRole(pool, "owner", { template: "ops.disk_low", vars: { free_pct: String(diskFreePct), free_gb: (disk.freeBytes / 1024 ** 3).toFixed(1), threshold_pct: String(DISK_FREE_ALERT_PCT) },
      dedupeKey: `ops.disk_low:${istDate(now)}` }, now);
    alerts.push("disk");
  }
  return { errors, failingJobs: failing.length, diskFreePct, alerts };
}

/** The daily reminder to sponsors of statement lines still unmatched after the rule's days. */
export async function alertUnmatchedLines(pool: Pool, now = new Date()): Promise<{ lines: number }> {
  const days = (await currentRuleSet(pool)).values.unmatched_line_alert_days;
  const r = (await pool.query<{ n: string; total: string | null; oldest: string | null }>(
    `SELECT count(*) AS n, sum(amount_paise) AS total, to_char(min(txn_date), 'YYYY-MM-DD') AS oldest
       FROM bank_statement_lines WHERE matched_type = 'unmatched' AND txn_date <= $1::date`, [istDate(new Date(now.getTime() - days * DAY_MS))])).rows[0]!;
  const lines = Number(r.n);
  if (lines > 0) {
    await notifyRole(pool, "sponsor", { template: "statement.unmatched_lines", vars: { count: String(lines), days: String(days), total: rupeesText(Number(r.total)), oldest: r.oldest! },
      dedupeKey: `statement.unmatched_lines:${istDate(now)}` }, now);
  }
  return { lines };
}

/** Whether the job worker is running: some job started within WORKER_STALE_MS. Not ok when no job has ever run either. */
export async function workerHealth(db: Db, now = new Date()): Promise<{ ok: boolean; lastStartedAt: Date | null }> {
  const last = (await db.query<{ at: Date | null }>("SELECT max(started_at) AS at FROM job_runs")).rows[0]!.at;
  return { ok: last !== null && now.getTime() - last.getTime() <= WORKER_STALE_MS, lastStartedAt: last };
}
