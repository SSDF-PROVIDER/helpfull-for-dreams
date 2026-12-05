import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json, requestCtx } from "@/lib/http";
import { LifecycleError, decideGraduation } from "@/lib/lifecycle";

const body = z.object({
  decisions: z.array(z.object({ personId: z.string().uuid(), decision: z.enum(["graduate", "keep_active"]), reason: z.string().max(500).optional() })).min(1).max(2000),
});

// Bulk decisions on the graduation list. Keeping a student active needs a reason. All or nothing.
export const POST = withPermission("student.edit_record", async (req, { principal }) => {
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    return json(await decideGraduation(getPool(), { adminId: principal.personId, ...parsed.data }, requestCtx(req)));
  } catch (e) {
    if (e instanceof LifecycleError) return json({ error: e.code, message: e.message, personIds: e.personIds }, 400);
    throw e;
  }
}, { stepUp: true });
