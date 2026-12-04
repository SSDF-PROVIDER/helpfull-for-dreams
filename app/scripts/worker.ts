// The background worker: runs the scheduled jobs (notifications, 48 hour changes, clean-up, ...).
// Start one beside the app (docker compose does). Several workers are safe: a slot runs only once.
//   npm run worker
import { buildJobs } from "../src/lib/job-registry";
import { getPool } from "../src/lib/db";
import { parseEnv } from "../src/lib/env";
import { runDueJobs } from "../src/lib/jobs";
import { getDelivery } from "../src/lib/delivery";
import { dispatchQueued } from "../src/lib/notifications";
import { assertDatabaseMatchesEnv, assertEnvironment } from "../src/lib/startup-check";
import { readStoredEnv } from "../src/lib/db";

const env = parseEnv();
assertEnvironment(env);
assertDatabaseMatchesEnv(env, await readStoredEnv());
const pool = getPool();
const jobs = buildJobs();
const every = Number(process.env.WORKER_INTERVAL_SECONDS ?? 15) * 1000;
const delivery = getDelivery();
let stop = false;
for (const sig of ["SIGTERM", "SIGINT"] as const) process.on(sig, () => { stop = true; });

console.log(JSON.stringify({ msg: "worker started", jobs: jobs.map((j) => j.name), intervalSeconds: every / 1000 }));
while (!stop) {
  try {
    for (const r of await runDueJobs(pool, jobs)) {
      if (r.status !== "succeeded" || (r.result && Object.values(r.result as object).some((v) => typeof v === "number" && v > 0))) {
        console.log(JSON.stringify({ job: r.job, slot: r.slot, status: r.status, attempts: r.attempts, result: r.result, error: r.error }));
      }
    }
    // Queued notifications go out on every pass (not once a minute), so an Emergency alert is not held back.
    const sent = await dispatchQueued(pool, new Date(), { delivery });
    if (sent.sent + sent.failed + sent.retried > 0) console.log(JSON.stringify({ msg: "notifications", ...sent }));
  } catch (e) {
    console.error(JSON.stringify({ msg: "worker pass failed", error: String(e) }));
  }
  for (let waited = 0; waited < every && !stop; waited += 500) await new Promise((r) => setTimeout(r, 500));
}
await pool.end();
console.log(JSON.stringify({ msg: "worker stopped" }));
