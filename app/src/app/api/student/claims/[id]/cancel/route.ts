import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { cancelClaim } from "@/lib/claims";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { domainErrorResponse } from "@/lib/route-errors";

const body = z.object({ reason: z.string().max(500).optional() });

// The student cancels their own claim, any time before a payment is recorded.
export const POST = withPermission("claim.submit_and_follow", async (req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  const parsed = body.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    const c = await cancelClaim(getPool(), { claimId: id, studentPersonId: principal.personId, reason: parsed.data.reason });
    return json({ status: c.status });
  } catch (e) {
    return domainErrorResponse(e);
  }
});
