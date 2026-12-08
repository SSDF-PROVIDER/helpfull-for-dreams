import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { erasureState, requestErasure } from "@/lib/privacy";
import { domainErrorResponse } from "@/lib/route-errors";

// Where the student's erasure stands: what must happen first, and when it would be carried out (#82).
export const GET = withPermission("claim.submit_and_follow", async (_req, { principal }) => json(await erasureState(getPool(), principal.personId)));

// The student asks for their details to be erased. It waits until it may be carried out; they can cancel until then.
export const POST = withPermission("claim.submit_and_follow", async (_req, { principal }) => {
  try {
    return json(await requestErasure(getPool(), principal.personId), 201);
  } catch (e) {
    return domainErrorResponse(e);
  }
});
