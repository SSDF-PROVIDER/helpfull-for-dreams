import { withPermission } from "@/lib/authz";
import { isClaimId } from "@/lib/claims";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { reviewClaim } from "@/lib/review";
import { domainErrorResponse } from "@/lib/route-errors";

// A claim in the approver's queue, as they review it (the opening is logged).
export const GET = withPermission("claim.open_assigned", async (_req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  if (!isClaimId(id)) return json({ error: "not_found" }, 404);
  try {
    return json(await reviewClaim(getPool(), { claimId: id, personId: principal.personId, roles: principal.roles }));
  } catch (e) {
    return domainErrorResponse(e);
  }
});
