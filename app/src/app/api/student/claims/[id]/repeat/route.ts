import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { startRecurring } from "@/lib/recurring";
import { domainErrorResponse } from "@/lib/route-errors";

// After the first month is approved, the student turns on "repeat monthly" for it (up to the end of the semester).
export const POST = withPermission("claim.submit_and_follow", async (_req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  try {
    return json(await startRecurring(getPool(), { studentPersonId: principal.personId, claimId: id }), 201);
  } catch (e) {
    return domainErrorResponse(e);
  }
});
