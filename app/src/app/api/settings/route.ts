import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { SETTINGS, currentRuleSet } from "@/lib/settings";
import { pendingFor } from "@/lib/two-person";

// Sponsors see the rules in force, what each setting means, and proposals waiting for them.
export const GET = withPermission("rules.manage", async (_req, { principal }) => {
  const db = getPool();
  const rules = await currentRuleSet(db);
  const waiting = (await pendingFor(db, principal.personId)).filter((a) => a.kind === "rules.change");
  return json({ version: rules.version, values: rules.values, catalogue: SETTINGS, waitingForYou: waiting });
});
