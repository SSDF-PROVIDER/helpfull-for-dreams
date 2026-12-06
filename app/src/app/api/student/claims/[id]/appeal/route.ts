import { z } from "zod";
import { appealClaim } from "@/lib/appeals";
import { withPermission } from "@/lib/authz";
import { isClaimId } from "@/lib/claims";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { domainErrorResponse } from "@/lib/route-errors";

const body = z.object({ reason: z.string().max(1000) });

// The student appeals their rejected claim, once, within the appeal time, saying why.
export const POST = withPermission("claim.submit_and_follow", async (req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  if (!isClaimId(id)) return json({ error: "not_found" }, 404);
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    const c = await appealClaim(getPool(), { claimId: id, studentPersonId: principal.personId, reason: parsed.data.reason });
    return json({ status: c.status });
  } catch (e) {
    return domainErrorResponse(e);
  }
});
