import { createHash } from "node:crypto";
import { statfs } from "node:fs/promises";
import type { Pool } from "pg";
import type { Db } from "./db-types";
import { rupeesText } from "./money";
import { notifyRole } from "./notifications";
import { parseEnv } from "./env";
import type { Env } from "./env";
import { currentRuleSet } from "./settings";
import { DAY_MS, HOUR_MS, MINUTE_MS, istDate, istDateTime } from "./time";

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
 * | Server error rate                     | owners   | here: errors recorded by instrumentation.ts and the job runner  |
 * | A scheduled job keeps failing         | owners   | here                                                             |
 * | Disk space low                        | owners   | here                                                             |
 * | Backup late, or restore test missed   | owners   | backups.ts, job `backup-check` (#81)                             |
 * | Downtime, stopped job worker          | outside  | an uptime monitor calls /api/health and /api/health/worker        |
 *
 * Each alert is sent once per thing it is about (a job run,
 * an hour of errors, a day of low disk), so a problem that lasts does not flood anyone. The owners' alert levels are server
 * settings (MONITOR_* in .env, see env.ts); the sponsors' one is a rule.
 */

/** The owners' alert levels, from the server's settings. */
export interface MonitorLimits { diskPath: string; diskFreePct: number; errorsPerHour: number; jobFailures: number; workerStaleMs: number }
export const monitorLimits = (env: Env = parseEnv()): MonitorLimits => ({
  diskPath: env.MONITOR_DISK_PATH, diskFreePct: env.MONITOR_DISK_FREE_PCT, errorsPerHour: env.MONITOR_ERRORS_PER_HOUR,
  jobFailures: env.MONITOR_JOB_FAILURES, workerStaleMs: env.MONITOR_WORKER_STALE_MINUTES * MINUTE_MS,
});

/** Error records are kept this long (housekeeping removes older ones). */
export const ERROR_EVENTS_KEEP_DAYS = 30;
/** Longest location and error type stored (the same limits as the table's checks, 0052_monitoring.sql). */
const LOCATION_MAX = 200;
const ERROR_TYPE_MAX = 100;
/** How many of the busiest locations the error alert names. */
const TOP_LOCATIONS = 3;
/** How far back failed job runs are looked at (older ones were reported already, or are history). */
const JOB_LOOKBACK_MS = DAY_MS;
const GIB = 1024 ** 3;

export type ErrorSource = "request" | "render" | "action" | "job";

/** Records one server error without its message (which may carry personal data): where, its type, and a fingerprint. */
export async function recordError(db: Db, p: { source: ErrorSource; location: string; error: unknown }, now = new Date()): Promise<void> {
  const e = p.error instanceof Error ? p.error : new Error(String(p.error));
  const fingerprint = createHash("sha256").update(`${e.name}\n${e.message}`).digest("hex").slice(0, 16);
  const location = p.location.split("?")[0]!.slice(0, LOCATION_MAX) || "unknown";
  await db.query("INSERT INTO error_events (occurred_at, source, location, error_type, fingerprint) VALUES ($1, $2, $3, $4, $5)",
    [now, p.source, location, (e.name || "Error").slice(0, ERROR_TYPE_MAX), fingerprint]);
}

export interface DiskUsage { freeBytes: number; totalBytes: number }
/** Free space on the disk holding `path` (MONITOR_DISK_PATH). */
export async function diskUsage(path: string): Promise<DiskUsage> {
  const s = await statfs(path);
  return { freeBytes: Number(s.bavail) * Number(s.bsize), totalBytes: Number(s.blocks) * Number(s.bsize) };
}

export interface MonitorReport { errors: number; failingJobs: number; diskFreePct: number | null; alerts: string[] }

/** The regular check for owners: error rate, failing jobs, disk. */
export async function runMonitoring(pool: Pool, now = new Date(), deps: { disk?: () => Promise<DiskUsage>; limits?: MonitorLimits } = {}): Promise<MonitorReport> {
  const limits = deps.limits ?? monitorLimits();
  const alerts: string[] = [];

  // Errors in the last hour; the alert is sent once per hour of the clock.
  const since = new Date(now.getTime() - HOUR_MS);
  const errs = (await pool.query<{ location: string; n: string }>(
    "SELECT location, count(*) AS n FROM error_events WHERE occurred_at > $1 AND occurred_at <= $2 GROUP BY location ORDER BY count(*) DESC", [since, now])).rows;
  const errors = errs.reduce((s, r) => s + Number(r.n), 0);
  if (errors >= limits.errorsPerHour) {
    const where = errs.slice(0, TOP_LOCATIONS).map((r) => `${r.location} (${r.n})`).join(", ");
    await notifyRole(pool, "owner", { template: "ops.errors", vars: { count: String(errors), threshold: String(limits.errorsPerHour), where }, dedupeKey: `ops.errors:${now.toISOString().slice(0, 13)}` }, now);
    alerts.push("errors");
  }

  // Job runs that have failed again and again (one alert per run). The error text stays in job_runs: it may hold personal data.
  const failing = (await pool.query<{ job: string; slot_at: Date; attempts: number }>(
    "SELECT job, slot_at, attempts FROM job_runs WHERE status = 'failed' AND attempts >= $1 AND started_at > $2 AND started_at <= $3 ORDER BY started_at",
    [limits.jobFailures, new Date(now.getTime() - JOB_LOOKBACK_MS), now])).rows;
  for (const j of failing) {
    await notifyRole(pool, "owner", { template: "ops.job_failed", vars: { job: j.job, attempts: String(j.attempts), slot: istDateTime(j.slot_at) },
      dedupeKey: `ops.job_failed:${j.job}:${j.slot_at.toISOString()}` }, now);
  }
  if (failing.length) alerts.push("jobs");

  // Disk: once a day while it stays low. A disk that cannot be read is reported as a job failure (the job throws).
  const disk = await (deps.disk ?? (() => diskUsage(limits.diskPath)))();
  const diskFreePct = disk.totalBytes > 0 ? Math.floor((disk.freeBytes / disk.totalBytes) * 100) : null;
  if (diskFreePct !== null && diskFreePct < limits.diskFreePct) {
    await notifyRole(pool, "owner", { template: "ops.disk_low", vars: { free_pct: String(diskFreePct), free_gb: (disk.freeBytes / GIB).toFixed(1), threshold_pct: String(limits.diskFreePct) },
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

/** Whether the job worker is running: some job started within MONITOR_WORKER_STALE_MINUTES. Not ok when no job has ever run either. */
export async function workerHealth(db: Db, now = new Date(), staleMs = monitorLimits().workerStaleMs): Promise<{ ok: boolean; lastStartedAt: Date | null }> {
  // Starts up to now only: a row dated ahead (a clock that jumped) must not keep the worker "healthy".
  const last = (await db.query<{ at: Date | null }>("SELECT max(started_at) AS at FROM job_runs WHERE started_at <= $1", [now])).rows[0]!.at;
  return { ok: last !== null && now.getTime() - last.getTime() <= staleMs, lastStartedAt: last };
}
