import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { SettingsError, approveRuleChange } from "@/lib/settings";
import { TwoPersonError } from "@/lib/two-person";

// The second sponsor approves. The person who proposed it cannot.
export const POST = withPermission("rules.manage", async (_req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  try {
    return json(await approveRuleChange(getPool(), { id, approvedBy: principal.personId }));
  } catch (e) {
    if (e instanceof TwoPersonError) return json({ error: e.code, message: e.message }, e.code === "unknown_action" ? 404 : e.code === "same_person" || e.code === "not_authorized_to_approve" ? 403 : 409);
    if (e instanceof SettingsError) return json({ error: e.code, problems: e.problems }, 400);
    throw e;
  }
}, { stepUp: true });
