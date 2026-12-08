import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { cancelErasure } from "@/lib/privacy";
import { domainErrorResponse } from "@/lib/route-errors";

// The student cancels their waiting erasure request (#82).
export const POST = withPermission("claim.submit_and_follow", async (_req, { principal }) => {
  try {
    return json(await cancelErasure(getPool(), principal.personId));
  } catch (e) {
    return domainErrorResponse(e);
  }
});
