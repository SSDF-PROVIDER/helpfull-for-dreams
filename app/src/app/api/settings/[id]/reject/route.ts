import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { rejectRuleChange } from "@/lib/settings";
import { TwoPersonError } from "@/lib/two-person";

const body = z.object({ reason: z.string().max(500).optional() });

export const POST = withPermission("rules.manage", async (req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  const parsed = body.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    await rejectRuleChange(getPool(), { id, rejectedBy: principal.personId, reason: parsed.data.reason });
    return json({ ok: true });
  } catch (e) {
    if (e instanceof TwoPersonError) return json({ error: e.code, message: e.message }, e.code === "unknown_action" ? 404 : e.code === "same_person" || e.code === "not_authorized_to_approve" ? 403 : 409);
    throw e;
  }
}, { stepUp: true });
