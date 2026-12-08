import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { isClaimId } from "@/lib/claims";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { reportNotReceived } from "@/lib/not-received";
import { domainErrorResponse } from "@/lib/route-errors";

const body = z.object({ note: z.string().max(1500).optional() });

// The student's "Not received" button (#63): opens a ticket naming the payment, once the set days have passed since it was recorded.
export const POST = withPermission("claim.submit_and_follow", async (req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  if (!isClaimId(id)) return json({ error: "not_found" }, 404);
  const parsed = body.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    return json(await reportNotReceived(getPool(), { studentPersonId: principal.personId, claimId: id, ...(parsed.data.note ? { note: parsed.data.note } : {}) }), 201);
  } catch (e) {
    return domainErrorResponse(e);
  }
});
