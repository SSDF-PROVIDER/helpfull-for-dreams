import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { isClaimId } from "@/lib/claims";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { recordPostCheck } from "@/lib/post-checks";
import { domainErrorResponse } from "@/lib/route-errors";

const body = z.object({ outcome: z.enum(["passed", "failed"]), note: z.string().max(1000).optional() });

// The result of a post-check of an automatic approval (#55): by the approver who holds it, or a sponsor while none does.
// A failure flags the claim and the student; it needs a fresh authenticator check, as a decision does.
export const POST = withPermission("claim.decide", async (req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  if (!isClaimId(id)) return json({ error: "not_found" }, 404);
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    return json(await recordPostCheck(getPool(), { claimId: id, personId: principal.personId, roles: principal.roles, ...parsed.data }));
  } catch (e) {
    return domainErrorResponse(e);
  }
}, { stepUp: true });
