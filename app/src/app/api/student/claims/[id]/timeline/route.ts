import { withPermission } from "@/lib/authz";
import { claimTimeline, getClaim } from "@/lib/claims";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { paymentsDelayedFor } from "@/lib/payment-safety";
import { domainErrorResponse } from "@/lib/route-errors";

// The student's own claim timeline. Staff are shown as "Approver", never by name.
export const GET = withPermission("claim.submit_and_follow", async (_req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  try {
    const db = getPool();
    const timeline = await claimTimeline(db, id, { kind: "student", personId: principal.personId }); // throws unless it is theirs
    const paymentsDelayed = await paymentsDelayedFor(db, (await getClaim(db, id))!.status);
    return json({ timeline, paymentsDelayed });
  } catch (e) {
    return domainErrorResponse(e);
  }
});
