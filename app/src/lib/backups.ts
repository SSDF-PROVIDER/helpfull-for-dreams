import { verifyChain } from "./audit";
import { unwrapKey } from "./crypto";
import type { Db } from "./db-types";
import { balances, verifyLedger } from "./ledger";
import type { Balances } from "./ledger";
import { notifyRole } from "./notifications";
import { DAY_MS, HOUR_MS, MINUTE_MS, istDate, istDateTime } from "./time";

/**
 * Backups (issue #81, plan section 15; ops/backup/README.md). pgBackRest makes them, outside the app: a full backup every night
 * and every change (WAL) as it happens. Here: the owners' alerts when one is late, and the check of a restored database.
 */
export const FULL_BACKUP_MAX_HOURS = 26; // nightly, with time to spare
export const WAL_MAX_MINUTES = 15; // the plan's RPO; a WAL file is sent at least every 5 minutes
export const RESTORE_TEST_MAX_DAYS = 35; // monthly

export interface Archiver { lastArchivedAt: Date | null; serverStartedAt: Date }
const readArchiver = async (db: Db): Promise<Archiver> => {
  const r = (await db.query<{ at: Date | null; started: Date }>("SELECT last_archived_time AS at, pg_postmaster_start_time() AS started FROM pg_stat_archiver")).rows[0]!;
  return { lastArchivedAt: r.at, serverStartedAt: r.started };
};

/**
 * Alerts the owners (each problem once a day) when backups are late. It looks for recent successes rather than for failures, so a
 * backup that was never started is noticed too. Only production is backed up, so elsewhere it does nothing.
 */
export async function checkBackups(db: Db, now: Date, opts: { expected: boolean; archiver?: Archiver }): Promise<{ problems: string[] }> {
  if (!opts.expected) return { problems: [] };
  const newest = (await db.query<{ full: Date | null; first_full: Date | null; test: Date | null }>(
    `SELECT max(finished_at) FILTER (WHERE kind = 'full') AS full, min(finished_at) FILTER (WHERE kind = 'full') AS first_full,
            max(finished_at) FILTER (WHERE kind = 'restore_test') AS test FROM backup_runs WHERE finished_at <= $1`, [now])).rows[0]!;
  const olderThan = (at: Date | null, ms: number) => at === null || now.getTime() - at.getTime() > ms;
  const when = (at: Date | null) => (at ? `the last was ${istDateTime(at)} India time` : "there has never been one");
  const found: { key: string; problem: string }[] = [];

  if (olderThan(newest.full, FULL_BACKUP_MAX_HOURS * HOUR_MS)) found.push({ key: "full", problem: `No full backup in the last ${FULL_BACKUP_MAX_HOURS} hours (${when(newest.full)}).` });

  const a = opts.archiver ?? (await readArchiver(db));
  // A server that has just started gets the same time to send its first file.
  if (olderThan(a.lastArchivedAt, WAL_MAX_MINUTES * MINUTE_MS) && olderThan(a.serverStartedAt, WAL_MAX_MINUTES * MINUTE_MS)) {
    found.push({ key: "wal", problem: `Changes have not reached the backup storage for ${WAL_MAX_MINUTES} minutes (${when(a.lastArchivedAt)}).` });
  }

  // The first test is due a month after the first backup.
  if (newest.first_full && olderThan(newest.test ?? newest.first_full, RESTORE_TEST_MAX_DAYS * DAY_MS)) {
    found.push({ key: "restore_test", problem: `No restore test in the last ${RESTORE_TEST_MAX_DAYS} days (${when(newest.test)}).` });
  }
  for (const f of found) await notifyRole(db, "owner", { template: "ops.backup", vars: { problem: f.problem }, dedupeKey: `ops.backup:${f.key}:${istDate(now)}` }, now);
  return { problems: found.map((f) => f.key) };
}

export interface RestoreCheck { ok: boolean; problems: string[]; newestData: Date | null; ledgerTransactions: number; auditRows: number; balances: Balances }

/**
 * Whether a restored database can be trusted: every ledger balance is the sum of its entries, the audit log's chain is whole, and
 * (when a limit is given) the newest data is no older than it: the worker writes a job run every minute, so production's data is
 * never older than that. With the master key, also that it opens the restored data.
 */
export async function checkRestored(db: Db, opts: { asOf: Date; maxLagMinutes?: number; masterKey?: Buffer }): Promise<RestoreCheck> {
  const problems: string[] = [];
  const ledger = await verifyLedger(db);
  if (!ledger.ok) problems.push(...ledger.problems.map((p) => `ledger: ${p}`));
  const chain = await verifyChain(db);
  if (!chain.ok) problems.push(`audit log: row ${chain.brokenAtSeq}: ${chain.reason}`);

  const newestData = (await db.query<{ at: Date | null }>("SELECT GREATEST((SELECT max(started_at) FROM job_runs), (SELECT max(occurred_at) FROM audit_events)) AS at")).rows[0]!.at;
  if (opts.maxLagMinutes !== undefined) {
    const lag = newestData ? Math.ceil((opts.asOf.getTime() - newestData.getTime()) / MINUTE_MS) : null;
    if (lag === null) problems.push("the database is empty");
    else if (lag > opts.maxLagMinutes) problems.push(`the newest data is ${lag} minutes old (limit ${opts.maxLagMinutes})`);
  }
  if (opts.masterKey) {
    const key = (await db.query<{ person_id: string; wrapped_key: Buffer }>("SELECT person_id, wrapped_key FROM person_keys WHERE wrapped_key IS NOT NULL LIMIT 1")).rows[0];
    try {
      if (key) unwrapKey(opts.masterKey, key.wrapped_key, key.person_id);
    } catch {
      problems.push("MASTER_KEY does not open this database: personal data and files are unreadable");
    }
  }
  return { ok: problems.length === 0, problems, newestData, ledgerTransactions: ledger.ok ? ledger.transactions : 0, auditRows: chain.ok ? chain.count : 0, balances: await balances(db) };
}
