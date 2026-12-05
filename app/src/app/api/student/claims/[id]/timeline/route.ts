import { withPermission } from "@/lib/authz";
import { claimTimeline } from "@/lib/claims";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { domainErrorResponse } from "@/lib/route-errors";

// The student's own claim timeline. Staff are shown as "Approver", never by name.
export const GET = withPermission("claim.submit_and_follow", async (_req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  try {
    return json({ timeline: await claimTimeline(getPool(), id, { kind: "student", personId: principal.personId }) });
  } catch (e) {
    return domainErrorResponse(e);
  }
});
