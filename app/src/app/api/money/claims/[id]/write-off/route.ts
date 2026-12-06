import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { requestWriteOff } from "@/lib/recovery";
import { domainErrorResponse } from "@/lib/route-errors";

const body = z.object({ reason: z.string().max(500) });

// After day 45: ask to write the money off. A second sponsor approves it (POST /api/approvals/{id}/approve).
export const POST = withPermission("money.refund_writeoff_reconcile", async (req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    return json(await requestWriteOff(getPool(), { claimId: id, sponsorPersonId: principal.personId, reason: parsed.data.reason }), 202);
  } catch (e) {
    return domainErrorResponse(e);
  }
});
