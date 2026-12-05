import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { RecoveryError, reviewRecovery } from "@/lib/contact";
import { getPool } from "@/lib/db";
import { json, requestCtx } from "@/lib/http";

const body = z.object({ decision: z.enum(["approve", "reject"]), identityChecked: z.boolean().optional(), reason: z.string().max(500).optional() });

export const POST = withPermission("account.recovery_review", async (req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    await reviewRecovery(getPool(), { id, adminId: principal.personId, ...parsed.data }, requestCtx(req));
    return json({ ok: true });
  } catch (e) {
    if (e instanceof RecoveryError) return json({ error: e.code }, e.code === "unknown_request" ? 404 : 400);
    throw e;
  }
}, { stepUp: true });
