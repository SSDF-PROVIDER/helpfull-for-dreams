import { z } from "zod";
import { approverErrorResponse } from "@/lib/approver-routes";
import { pauseApprover } from "@/lib/approvers";
import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";

const body = z.object({ reason: z.string().max(500) });

// Pause an approver: no new claims, and their open claims go back to round-robin.
export const POST = withPermission("approvers.manage", async (req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    return json(await pauseApprover(getPool(), { sponsorPersonId: principal.personId, approverPersonId: id, reason: parsed.data.reason }));
  } catch (e) {
    return approverErrorResponse(e);
  }
});
