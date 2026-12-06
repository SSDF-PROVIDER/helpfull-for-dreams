import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { approverDashboard } from "@/lib/review";
import { domainErrorResponse } from "@/lib/route-errors";

// The approver's own dashboard: counts, today's approved amount against the cap, and their assigned claims.
export const GET = withPermission("claim.decide", async (_req, { principal }) => {
  try {
    return json(await approverDashboard(getPool(), principal.personId));
  } catch (e) {
    return domainErrorResponse(e);
  }
});
