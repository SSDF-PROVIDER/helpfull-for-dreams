import { z } from "zod";
import { withSession } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { stepUpValid } from "@/lib/sessions";
import { TwoPersonError, rejectAction } from "@/lib/two-person";

const body = z.object({ reason: z.string().max(500).optional() });

export const POST = withSession(async (req, principal, routeCtx: { params: Promise<{ id: string }> }) => {
  if (!stepUpValid(principal.stepUpAt ?? null)) return json({ error: "step_up_required" }, 403);
  const { id } = await routeCtx.params;
  const parsed = body.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    await rejectAction(getPool(), { id, rejectedBy: principal.personId, reason: parsed.data.reason });
    return json({ ok: true });
  } catch (e) {
    if (e instanceof TwoPersonError) return json({ error: e.code, message: e.message }, e.code === "unknown_action" ? 404 : e.code === "same_person" || e.code.startsWith("not_authorized") ? 403 : 409);
    throw e;
  }
});
