// Run once after restoring production from a backup, before the app starts (issue #81, ops/backup/README.md). It pauses payments:
// the backup may have forgotten payments that really happened, so they are compared with the bank statement before anyone pays.
import { getPool, readStoredEnv } from "../src/lib/db";
import { parseEnv } from "../src/lib/env";
import { openPause } from "../src/lib/payment-safety";
import { assertDatabaseMatchesEnv, assertEnvironment } from "../src/lib/startup-check";
import { withTransaction } from "../src/lib/tx";

const env = parseEnv();
assertEnvironment(env);
assertDatabaseMatchesEnv(env, await readStoredEnv());
const pool = getPool();
const { alreadyPaused } = await withTransaction(pool, (db) =>
  openPause(db, { kind: "reconciliation", reason: "The database was restored from a backup. Import the latest bank statement and record any payment missing here before resuming.", pausedBy: null }));
console.log(alreadyPaused ? "Payments were already paused. Tell the sponsors not to resume before comparing with the bank statement." : "Payments are paused until two sponsors sign off.");
await pool.end();
