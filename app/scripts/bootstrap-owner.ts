// Creates the first owner invite. Nobody can sign in until an owner exists and
// invites cannot be created from the app without one, so this runs once from a shell.
//   npm run bootstrap-owner -- "Full Name" owner@example.org [owner,sponsor]
import { getPool } from "../src/lib/db";
import { parseEnv } from "../src/lib/env";
import { assertEnvironment } from "../src/lib/startup-check";
import { createStaffInvite } from "../src/lib/staff-auth";
import type { Role } from "../src/lib/permissions";

const [name, email, rolesArg = "owner,sponsor"] = process.argv.slice(2);
if (!name || !email) {
  console.error('usage: npm run bootstrap-owner -- "Full Name" email [owner,sponsor]');
  process.exit(1);
}
const env = parseEnv();
assertEnvironment(env);
const pool = getPool();
const roles = rolesArg.split(",") as Role[];
// The owner is always a sponsor too: one person, one menu that starts on Money.
if (roles.includes("owner") && !roles.includes("sponsor")) roles.push("sponsor");
const owners = await pool.query("SELECT 1 FROM users WHERE role = 'owner' LIMIT 1");
if (owners.rows.length > 0 && !process.argv.includes("--force")) {
  console.error("An owner already exists. Owners invite other staff from the app. Use --force only to add another.");
  process.exit(1);
}
const invite = await createStaffInvite(pool, { invitedBy: null, name, email, roles });
console.log(`Invite for ${email} (${roles.join(", ")}), valid until ${invite.expiresAt.toISOString()}`);
console.log(`Open this link once, or give it to them privately (it is not stored in clear):\n${env.PUBLIC_BASE_URL}/staff/accept?token=${invite.token}`);
await pool.end();
