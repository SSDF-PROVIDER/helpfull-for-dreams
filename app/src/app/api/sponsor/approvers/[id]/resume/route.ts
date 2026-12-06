import { approverErrorResponse } from "@/lib/approver-routes";
import { resumeApprover } from "@/lib/approvers";
import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";

// Resume a paused approver.
export const POST = withPermission("approvers.manage", async (_req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  try {
    await resumeApprover(getPool(), { sponsorPersonId: principal.personId, approverPersonId: id });
    return json({ ok: true });
  } catch (e) {
    return approverErrorResponse(e);
  }
});
