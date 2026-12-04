import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { SettingsError, proposeRuleChange } from "@/lib/settings";

const body = z.object({ changes: z.record(z.string(), z.unknown()), reason: z.string().max(500) });

// A sponsor proposes new values. Nothing changes until a different sponsor approves.
export const POST = withPermission("rules.manage", async (req, { principal }) => {
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    return json({ id: await proposeRuleChange(getPool(), { proposedBy: principal.personId, ...parsed.data }) });
  } catch (e) {
    if (e instanceof SettingsError) return json({ error: e.code, problems: e.problems }, 400);
    throw e;
  }
}, { stepUp: true });
