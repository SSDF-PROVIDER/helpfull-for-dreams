// Checks a restored database (issue #81, ops/backup/README.md). Needs only DATABASE_URL; with MASTER_KEY set it also checks that key.
//   npx tsx scripts/restore-check.ts [--max-lag-minutes 15] [--as-of 2026-12-11T01:30:00Z]
import { parseArgs } from "node:util";
import pg from "pg";
import { checkRestored } from "../src/lib/backups";

const { values } = parseArgs({ options: { "max-lag-minutes": { type: "string" }, "as-of": { type: "string" } } });
const { DATABASE_URL, MASTER_KEY } = process.env;
const asOf = values["as-of"] ? new Date(values["as-of"]) : new Date();
const lag = values["max-lag-minutes"];
const maxLagMinutes = lag === undefined ? undefined : Number(lag);
if (!DATABASE_URL || Number.isNaN(asOf.getTime()) || Number.isNaN(maxLagMinutes)) {
  console.error("Set DATABASE_URL; --max-lag-minutes is a number and --as-of a date");
  process.exit(2);
}
const pool = new pg.Pool({ connectionString: DATABASE_URL, max: 1 });
const result = await checkRestored(pool, { asOf, maxLagMinutes, masterKey: MASTER_KEY ? Buffer.from(MASTER_KEY, "base64") : undefined });
console.log(JSON.stringify(result, null, 2));
await pool.end();
process.exit(result.ok ? 0 : 1);
