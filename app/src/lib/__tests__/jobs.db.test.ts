import { afterAll, describe, expect, it } from "vitest";
import { buildJobs } from "../job-registry";
import { applyDueContactChanges, requestContactChange, verifyContactChange } from "../contact";
import { dailyAt, every, runDueJobs } from "../jobs";
import type { JobDef } from "../jobs";
import { hasDb, k, testPool, z } from "./helpers";
import { Capture, freshMobile, hours, makeStudent, mins } from "./students-helper";

let n = 0;
const name = () => `job-${Date.now().toString(36)}-${n++}`;

describe.skipIf(!hasDb)("scheduled jobs (#27)", () => {
  const db = testPool();
  afterAll(() => db.end());
  const counting = (over: Partial<JobDef> = {}) => {
    const calls: Date[] = [];
    const job: JobDef = { name: name(), schedule: every(10), run: async ({ slot }) => { calls.push(slot); return { n: calls.length }; }, ...over };
    return { job, calls };
  };
  const rows = async (job: string) => (await db.query<{ status: string; attempts: number }>("SELECT status, attempts FROM job_runs WHERE job = $1 ORDER BY slot_at", [job])).rows;

  it("a job run twice for the same slot has no double effect", async () => {
    const { job, calls } = counting();
    const t = z("2040-01-01T10:03:00Z");
    await runDueJobs(db, [job], t);
    await runDueJobs(db, [job], t);
    await runDueJobs(db, [job], z("2040-01-01T10:09:59Z")); // later in the same slot
    expect(calls).toHaveLength(1);
    await runDueJobs(db, [job], z("2040-01-01T10:10:00Z")); // the next slot runs
    expect(calls).toHaveLength(2);
  });

  it("the first run does not back-fill history", async () => {
    const { job, calls } = counting({ schedule: dailyAt("03:00") });
    await runDueJobs(db, [job], z("2040-03-10T12:00:00Z"));
    expect(calls).toHaveLength(1);
  });

  it("after downtime the missed slots run once, and the skipped ones are recorded", async () => {
    const { job, calls } = counting({ schedule: dailyAt("03:00") });
    await runDueJobs(db, [job], z("2040-03-01T22:00:00Z")); // normal day
    await runDueJobs(db, [job], z("2040-03-05T12:00:00Z")); // the worker was down for four days
    expect(calls).toHaveLength(2); // one before the outage, ONE after it
    // four days down = three daily slots missed: two are skipped (and stay visible), the latest runs once
    expect((await rows(job.name)).map((r) => r.status)).toEqual(["succeeded", "skipped", "skipped", "succeeded"]);
  });

  it("jobs that need every slot can catch up one by one, within a limit", async () => {
    const { job, calls } = counting({ schedule: dailyAt("03:00"), catchUp: "each", maxCatchUp: 3 });
    await runDueJobs(db, [job], z("2040-04-01T22:00:00Z"));
    await runDueJobs(db, [job], z("2040-04-09T12:00:00Z")); // 8 days later: only the 3 most recent are run
    expect(calls).toHaveLength(1 + 3);
  });

  it("several workers at once run each slot only once", async () => {
    const { job } = counting();
    const t = z("2040-05-01T10:00:00Z");
    let ran = 0;
    job.run = async () => { ran++; await new Promise((r) => setTimeout(r, 120)); };
    await Promise.all(Array.from({ length: 6 }, () => runDueJobs(db, [job], t)));
    expect(ran).toBe(1);
    expect(await rows(job.name)).toEqual([{ status: "succeeded", attempts: 1 }]);
  });

  it("a failed run is recorded and tried again, up to a limit", async () => {
    let calls = 0;
    const job: JobDef = { name: name(), schedule: every(10), maxAttempts: 3, run: async () => { calls++; throw new Error("boom"); } };
    const t = z("2040-06-01T10:00:00Z");
    for (let i = 0; i < 5; i++) await runDueJobs(db, [job], t);
    expect(calls).toBe(3); // attempts 1, 2, 3, then it stops
    expect(await rows(job.name)).toEqual([{ status: "failed", attempts: 3 }]);
    const err = await db.query("SELECT error FROM job_runs WHERE job = $1", [job.name]);
    expect(err.rows[0].error).toBe("boom");
  });

  it("a failure that clears up is retried and then succeeds", async () => {
    let calls = 0;
    const job: JobDef = { name: name(), schedule: every(10), run: async () => { if (++calls < 3) throw new Error("not yet"); return { ok: true }; } };
    const t = z("2040-07-01T10:00:00Z");
    for (let i = 0; i < 4; i++) await runDueJobs(db, [job], t);
    expect(calls).toBe(3);
    expect(await rows(job.name)).toEqual([{ status: "succeeded", attempts: 3 }]);
  });

  it("a run that crashed mid-way is taken again after the timeout, but a live one is left alone", async () => {
    const { job } = counting({ schedule: dailyAt("03:00"), timeoutMs: 10 * 60_000 });
    let calls = 0;
    job.run = async () => { calls++; };
    const slot = z("2040-08-01T21:30:00Z"); // 03:00 India, the only slot in this window
    await db.query("INSERT INTO job_runs (job, slot_at, status, started_at) VALUES ($1, $2, 'running', $3)", [job.name, slot, mins(slot, 1)]);
    await runDueJobs(db, [job], mins(slot, 5)); // started 4 minutes ago: still running
    expect(calls).toBe(0);
    await runDueJobs(db, [job], mins(slot, 12)); // started 11 minutes ago: assumed crashed
    expect(calls).toBe(1);
    expect(await rows(job.name)).toEqual([{ status: "succeeded", attempts: 2 }]);
  });

  it("the built-in jobs are idempotent: due 48 hour changes apply once, not twice", async () => {
    const d = new Capture();
    const s = await makeStudent(db);
    const fresh = freshMobile();
    const t0 = mins(s.now, 1);
    await requestContactChange(db, { personId: s.personId, field: "mobile", newValue: fresh }, {}, t0, { delivery: d, baseUrl: "https://x.test" }, k);
    await verifyContactChange(db, { personId: s.personId, code: d.code("sms", fresh) }, {}, t0, { delivery: d, baseUrl: "https://x.test" }, k);
    const due = hours(t0, 49);
    expect(await applyDueContactChanges(db, due, { delivery: d }, k)).toBeGreaterThanOrEqual(1);
    expect(await applyDueContactChanges(db, due, { delivery: d }, k)).toBe(0);
    expect(await applyDueContactChanges(db, hours(due, 1), { delivery: d }, k)).toBe(0);
  });

  // This test runs against what every earlier test file left in the shared database, so its cost grows with them, not with the jobs:
  // - the claim-assignment job tells every sponsor about each claim no approver can take, and hundreds of sponsors and claims are left
  //   behind (a few seconds of work). The time limit (the last argument) is generous for that; production has a handful of sponsors.
  // - the emails those files left queued (a notice to every sponsor runs to thousands) are set aside first, as the notifications test
  //   does: sending them all is not what this test checks, and would take minutes.
  // It checks that each job runs and reports no failures, not how fast.
  it("every built-in job runs without error, and housekeeping can run twice", async () => {
    await db.query("UPDATE notification_deliveries SET status = 'skipped', error = 'left by an earlier test file' WHERE status = 'queued'");
    const jobs = buildJobs({ delivery: new Capture() });
    expect(jobs.map((j) => j.name)).toEqual(expect.arrayContaining(["notifications-dispatch", "contact-changes-due", "recoveries-due", "proof-images-purge", "two-person-expire", "housekeeping"]));
    expect(new Set(jobs.map((j) => j.name)).size).toBe(jobs.length);
    const now = new Date();
    for (const j of jobs) {
      // A job that works through many items catches each item's error and counts it in `failed`, so finishing is not enough.
      const report = await j.run({ pool: db, now, slot: now });
      expect({ job: j.name, failed: report?.failed ?? 0 }).toEqual({ job: j.name, failed: 0 });
      if (j.name === "housekeeping") expect(await j.run({ pool: db, now, slot: now })).toMatchObject({ rateEvents: 0 });
    }
  }, 180_000);
});
