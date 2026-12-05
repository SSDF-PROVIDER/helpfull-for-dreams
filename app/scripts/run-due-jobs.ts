// Runs every job that is due, once, then exits. For cron or a manual catch-up:   npm run jobs:once
// The long-running worker (npm run worker) does the same thing in a loop.
import { buildJobs } from "../src/lib/job-registry";
import { getPool } from "../src/lib/db";
import { parseEnv } from "../src/lib/env";
import { runDueJobs } from "../src/lib/jobs";
import { assertEnvironment } from "../src/lib/startup-check";

assertEnvironment(parseEnv());
const pool = getPool();
console.log(JSON.stringify(await runDueJobs(pool, buildJobs()), null, 2));
await pool.end();
