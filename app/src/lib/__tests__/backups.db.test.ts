import { randomBytes } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import type { PoolClient } from "pg";
import { FULL_BACKUP_MAX_HOURS, RESTORE_TEST_MAX_DAYS, WAL_MAX_MINUTES, checkBackups, checkRestored } from "../backups";
import { createPerson } from "../personal-data";
import { DAY_MS, HOUR_MS, MINUTE_MS } from "../time";
import { hasDb, testKeys, testPool } from "./helpers";
import { makeStaff } from "./students-helper";

describe.skipIf(!hasDb)("backups (#81)", () => {
  const db = testPool();
  afterAll(() => db.end());
  // Each test sees only its own backup records, and leaves nothing behind.
  const alone = async (fn: (c: PoolClient) => Promise<void>) => {
    const c = await db.connect();
    try {
      await c.query("BEGIN");
      await c.query("DELETE FROM backup_runs");
      await fn(c);
    } finally { await c.query("ROLLBACK"); c.release(); }
  };
  const now = new Date("2101-03-10T06:00:00Z");
  const ago = (ms: number) => new Date(now.getTime() - ms);
  const ran = (c: PoolClient, kind: string, at: Date) => c.query("INSERT INTO backup_runs (kind, finished_at) VALUES ($1, $2)", [kind, at]);
  const fresh = { lastArchivedAt: ago(MINUTE_MS), serverStartedAt: ago(DAY_MS) };

  it("recent backups are quiet; a late full backup alerts the owners once a day", async () => {
    const owner = await makeStaff(db, "owner");
    await alone(async (c) => {
      await ran(c, "full", ago(FULL_BACKUP_MAX_HOURS * HOUR_MS));
      expect((await checkBackups(c, now, { expected: true, archiver: fresh })).problems).toEqual([]);
      const late = new Date(now.getTime() + MINUTE_MS);
      const archiver = { ...fresh, lastArchivedAt: now };
      expect((await checkBackups(c, late, { expected: true, archiver })).problems).toEqual(["full"]);
      await checkBackups(c, late, { expected: true, archiver });
      const sent = (await c.query("SELECT vars FROM notifications WHERE person_id = $1 AND template = 'ops.backup'", [owner])).rows;
      expect(sent).toHaveLength(1);
      expect(sent[0].vars.problem).toContain("2101-03-09 09:30"); // 04:00 UTC
    });
  });

  it("a backup that has never run alerts; a server that has just started is given time to send its first changes", async () => {
    await alone(async (c) => {
      const never = { lastArchivedAt: null, serverStartedAt: ago(DAY_MS) };
      expect((await checkBackups(c, now, { expected: true, archiver: never })).problems).toEqual(["full", "wal"]);
      expect((await checkBackups(c, now, { expected: true, archiver: { ...never, serverStartedAt: ago(MINUTE_MS) } })).problems).toEqual(["full"]);
      expect((await checkBackups(c, now, { expected: false, archiver: never })).problems).toEqual([]); // not production
    });
  });

  it("changes stuck on the server alert after 15 minutes", async () => {
    await alone(async (c) => {
      await ran(c, "full", ago(HOUR_MS));
      const at = (m: number) => ({ ...fresh, lastArchivedAt: ago(m * MINUTE_MS) });
      expect((await checkBackups(c, now, { expected: true, archiver: at(WAL_MAX_MINUTES) })).problems).toEqual([]);
      expect((await checkBackups(c, now, { expected: true, archiver: at(WAL_MAX_MINUTES + 1) })).problems).toEqual(["wal"]);
      await checkBackups(c, now, { expected: true }); // reads PostgreSQL's own figures
    });
  });

  it("the monthly restore test is asked for, first a month after the first backup", async () => {
    await alone(async (c) => {
      const due = async () => (await checkBackups(c, now, { expected: true, archiver: fresh })).problems;
      await ran(c, "full", ago(HOUR_MS));
      expect(await due()).toEqual([]);
      await ran(c, "full", ago((RESTORE_TEST_MAX_DAYS + 1) * DAY_MS));
      expect(await due()).toEqual(["restore_test"]);
      await ran(c, "restore_test", ago(DAY_MS));
      expect(await due()).toEqual([]);
    });
  });

  it("a restored database is refused when its data is old, its ledger does not add up, its audit log was changed or the key is wrong", async () => {
    await createPerson(db, testKeys);
    await alone(async (c) => {
      const asOf = new Date("2999-01-01T00:00:00Z");
      await c.query("INSERT INTO job_runs (job, slot_at, status, started_at) VALUES ('test-restore', $1, 'succeeded', $1)", [new Date(asOf.getTime() - 10 * MINUTE_MS)]);
      const check = (o: object = {}) => checkRestored(c, { asOf, ...o });
      expect((await check({ maxLagMinutes: 9 })).problems).toEqual(["the newest data is 10 minutes old (limit 9)"]);
      expect((await check({ maxLagMinutes: 10, masterKey: testKeys.master })).problems).toEqual([]);
      expect((await check({ masterKey: randomBytes(32) })).problems[0]).toMatch(/MASTER_KEY/);
      // Damage a real restore could show, written past the guards.
      await c.query("SET LOCAL session_replication_role = replica");
      await c.query("UPDATE ledger_accounts SET balance_paise = balance_paise + 1 WHERE code = 'trust_bank'");
      await c.query("UPDATE audit_events SET action = 'changed' WHERE seq = (SELECT max(seq) FROM audit_events)");
      const bad = await check();
      expect(bad.ok).toBe(false);
      expect(bad.problems.join()).toMatch(/ledger: trust_bank.*audit log: row/);
    });
  });
});
