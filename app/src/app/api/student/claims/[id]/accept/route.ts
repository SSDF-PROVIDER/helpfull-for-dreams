import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { acceptPartial } from "@/lib/review";
import { domainErrorResponse } from "@/lib/route-errors";

// The student accepts the part of their claim that was approved.
export const POST = withPermission("claim.submit_and_follow", async (_req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  try {
    return json(await acceptPartial(getPool(), { claimId: id, studentPersonId: principal.personId }));
  } catch (e) {
    return domainErrorResponse(e);
  }
});
