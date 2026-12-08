import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { every, runDueJobs } from "../jobs";
import { DISK_FREE_ALERT_PCT, ERRORS_PER_HOUR_ALERT, JOB_FAILURES_ALERT, WORKER_STALE_MS, alertUnmatchedLines, recordError, runMonitoring, workerHealth } from "../monitoring";
import { MINUTE_MS } from "../time";
import { hasDb, testPool } from "./helpers";
import { makeStaff } from "./students-helper";

// Each test runs at its own moment far from today (a random year, so a second run on the same database differs too): the shared
// test database's other rows never fall in its windows.
const at = (fromYear: number, rest: string) => new Date(`${fromYear + Math.floor(Math.random() * 400)}${rest}`);
describe.skipIf(!hasDb)("monitoring and alerts (#80)", () => {
  const db = testPool();
  afterAll(() => db.end());
  const fine = async () => ({ freeBytes: 80, totalBytes: 100 });
  const got = async (personId: string, template: string) => (await db.query("SELECT vars FROM notifications WHERE person_id = $1 AND template = $2", [personId, template])).rows;

  it("server errors are counted without their message; many in an hour alert the owners, once for that hour", async () => {
    const owner = await makeStaff(db, "owner");
    const t = at(2100, "-03-01T10:20:00Z");
    for (let i = 0; i < ERRORS_PER_HOUR_ALERT - 1; i++) await recordError(db, { source: "request", location: "/api/claims/[id]?secret=x", error: new Error(`mobile 98765${i} failed`) }, t);
    const row = (await db.query("SELECT * FROM error_events WHERE occurred_at = $1 LIMIT 1", [t])).rows[0]!;
    expect(row).toMatchObject({ source: "request", location: "/api/claims/[id]", error_type: "Error" });
    expect(JSON.stringify(row)).not.toContain("98765");

    expect((await runMonitoring(db, t, { disk: fine })).alerts).toEqual([]);
    await recordError(db, { source: "job", location: "some-job", error: new TypeError("x") }, t);
    expect(await runMonitoring(db, t, { disk: fine })).toMatchObject({ errors: ERRORS_PER_HOUR_ALERT, alerts: ["errors"] });
    await runMonitoring(db, new Date(t.getTime() + MINUTE_MS), { disk: fine });
    const sent = await got(owner, "ops.errors");
    expect(sent).toHaveLength(1);
    expect(sent[0].vars.where).toContain("/api/claims/[id] (19)");
  });

  it("a job run that failed again and again alerts the owners once; a job's failure is also counted as an error", async () => {
    const owner = await makeStaff(db, "owner");
    const t = at(2100, "-05-01T06:00:00Z");
    const name = `test-failing-${randomUUID()}`;
    const job = { name, schedule: every(60), catchUp: "once" as const, run: async () => { throw new Error("boom"); } };
    for (let i = 0; i < JOB_FAILURES_ALERT - 1; i++) await runDueJobs(db, [job], t);
    expect((await runMonitoring(db, t, { disk: fine })).failingJobs).toBe(0);
    await runDueJobs(db, [job], t);
    expect((await runMonitoring(db, t, { disk: fine })).alerts).toContain("jobs");
    await runMonitoring(db, new Date(t.getTime() + 15 * MINUTE_MS), { disk: fine });
    const sent = await got(owner, "ops.job_failed");
    expect(sent).toHaveLength(1);
    expect(sent[0].vars).toMatchObject({ job: name, attempts: String(JOB_FAILURES_ALERT), error: expect.stringContaining("boom") });
    expect((await db.query("SELECT count(*)::int AS n FROM error_events WHERE source = 'job' AND location = $1", [name])).rows[0]!.n).toBe(JOB_FAILURES_ALERT);
  });

  it("low disk alerts the owners once a day", async () => {
    const owner = await makeStaff(db, "owner");
    const t = at(2100, "-07-01T06:00:00Z");
    const low = async () => ({ freeBytes: (DISK_FREE_ALERT_PCT - 5) * 1024 ** 3, totalBytes: 100 * 1024 ** 3 });
    expect(await runMonitoring(db, t, { disk: fine })).toMatchObject({ diskFreePct: 80, alerts: [] });
    expect(await runMonitoring(db, t, { disk: low })).toMatchObject({ diskFreePct: DISK_FREE_ALERT_PCT - 5, alerts: ["disk"] });
    await runMonitoring(db, new Date(t.getTime() + 60 * MINUTE_MS), { disk: low });
    const sent = await got(owner, "ops.disk_low");
    expect(sent).toHaveLength(1);
    expect(sent[0].vars).toMatchObject({ free_pct: String(DISK_FREE_ALERT_PCT - 5), free_gb: "10.0" });
  });

  it("statement lines unmatched past the rule's days remind the sponsors daily; newer ones do not", async () => {
    const sponsor = await makeStaff(db, "sponsor");
    const imp = randomUUID();
    const year = 1500 + Math.floor(Math.random() * 400);
    await db.query(
      `INSERT INTO bank_statement_imports (id, file_sha256, period_from, period_to, opening_balance_paise, closing_balance_paise, lines_total, lines_new, uploaded_by, uploaded_at)
       VALUES ($1, $2, $4, $4, 0, 0, 1, 1, $3, now())`, [imp, randomUUID().replaceAll("-", "").padEnd(64, "0"), sponsor, `${year}-01-10`]);
    await db.query("INSERT INTO bank_statement_lines (import_id, line_no, txn_date, direction, amount_paise, fingerprint) VALUES ($1, 1, $2, 'credit', 70000, $3)", [imp, `${year}-01-10`, randomUUID()]);
    // Two days after it: within the default 3 days (and no other line is that old).
    expect(await alertUnmatchedLines(db, new Date(`${year}-01-12T06:00:00Z`))).toEqual({ lines: 0 });
    // Four days after: every line that old counts (the shared database has newer ones too), the reminder goes out.
    expect((await alertUnmatchedLines(db, new Date(`${year}-01-14T06:00:00Z`))).lines).toBe(1);
    const sent = await got(sponsor, "statement.unmatched_lines");
    expect(sent).toHaveLength(1);
    expect(sent[0].vars).toMatchObject({ count: "1", days: "3", total: "700", oldest: `${year}-01-10` });
  });

  it("the worker is healthy while jobs start; stopped once none has started for a while", async () => {
    const t = at(2100, "-09-01T06:00:00Z");
    await db.query("INSERT INTO job_runs (job, slot_at, status, started_at, finished_at) VALUES ($1, $2, 'succeeded', $2, $2)", [`test-worker-${randomUUID()}`, t]);
    expect((await workerHealth(db, new Date(t.getTime() + WORKER_STALE_MS))).ok).toBe(true);
    expect((await workerHealth(db, new Date(t.getTime() + WORKER_STALE_MS + MINUTE_MS))).ok).toBe(false);
  });
});
