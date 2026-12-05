import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { SettingsError, proposeGlobalChange } from "@/lib/settings";
import { TwoPersonError } from "@/lib/two-person";

const body = z.object({ changes: z.record(z.string(), z.unknown()), reason: z.string().max(500) });

// An owner proposes a global setting (the academic year start). A second owner must approve.
export const POST = withPermission("staff.create_and_settings", async (req, { principal }) => {
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    return json({ id: await proposeGlobalChange(getPool(), { proposedBy: principal.personId, ...parsed.data }) });
  } catch (e) {
    if (e instanceof SettingsError) return json({ error: e.code, message: e.message, problems: e.problems }, 400);
    if (e instanceof TwoPersonError) return json({ error: e.code, message: e.message }, 403);
    throw e;
  }
}, { stepUp: true });
