import { z } from "zod";
import { approverErrorResponse } from "@/lib/approver-routes";
import { proposeApproverDeactivation } from "@/lib/approvers";
import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";

const body = z.object({ reason: z.string().max(500) });

// Propose deactivating an approver; a second sponsor approves. Their open claims then go back to round-robin.
export const POST = withPermission("approvers.manage", async (req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    return json({ pendingId: await proposeApproverDeactivation(getPool(), { sponsorPersonId: principal.personId, approverPersonId: id, reason: parsed.data.reason }) }, 202);
  } catch (e) {
    return approverErrorResponse(e);
  }
}, { stepUp: true });
