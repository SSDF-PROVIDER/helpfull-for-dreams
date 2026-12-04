// Runs the time-based jobs once: apply contact changes and recoveries whose 48 hours are over, and
// delete proof images 90 days after the decision. Run it from a scheduler (for example every 10 minutes)
// until the scheduled-jobs framework (issue #27) takes over.   npm run due-jobs
import { applyDueContactChanges, applyDueRecoveries } from "../src/lib/contact";
import { getPool } from "../src/lib/db";
import { parseEnv } from "../src/lib/env";
import { purgeExpiredProofs } from "../src/lib/fallback";
import { assertEnvironment } from "../src/lib/startup-check";

assertEnvironment(parseEnv());
const pool = getPool();
const changes = await applyDueContactChanges(pool);
const recoveries = await applyDueRecoveries(pool);
const images = await purgeExpiredProofs(pool);
console.log(JSON.stringify({ contactChangesApplied: changes, recoveriesApplied: recoveries, proofImagesDeleted: images }));
await pool.end();
