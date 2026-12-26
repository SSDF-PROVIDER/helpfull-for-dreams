// Proposes the 15 starting categories (11 from the cost survey, 4 from requirements v1.1) on a new site, so nobody types them in. A second sponsor approves each one
// under "Waiting for you" (within 7 days). Running it again proposes nothing twice.
//   npm run load-categories -- sponsor@example.org
import { getPool } from "../src/lib/db";
import { parseEnv } from "../src/lib/env";
import { findPersonByLookup } from "../src/lib/personal-data";
import { assertEnvironment } from "../src/lib/startup-check";
import { proposeStartingCategories } from "../src/lib/starting-categories";

const email = process.argv[2]?.trim().toLowerCase();
if (!email) {
  console.error("usage: npm run load-categories -- <email of the sponsor or owner who proposes them>");
  process.exit(1);
}
assertEnvironment(parseEnv());
const pool = getPool();
const personId = await findPersonByLookup(pool, "email", email);
if (!personId || (await pool.query("SELECT 1 FROM users WHERE person_id = $1 AND role = 'sponsor' AND status = 'active'", [personId])).rows.length === 0) {
  console.error(`${email} is not an active sponsor. Use the email of an owner or sponsor who has finished setting up their account.`);
  process.exit(1);
}
const { proposed, skipped } = await proposeStartingCategories(pool, personId);
if (proposed.length > 0) console.log(`Proposed ${proposed.length}: ${proposed.join(", ")}.\nA different sponsor approves each one under "Waiting for you", within 7 days.`);
if (skipped.length > 0) console.log(`Already in the app or waiting for approval: ${skipped.join(", ")}.`);
await pool.end();
