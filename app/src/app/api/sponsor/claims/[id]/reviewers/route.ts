import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { isClaimId } from "@/lib/claims";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { REVIEW_TEXT, askReviewer } from "@/lib/reviewers";
import { domainErrorResponse } from "@/lib/route-errors";

const body = z.object({ reviewerPersonId: z.string().uuid(), question: z.string().max(REVIEW_TEXT.questionMax) });

// A sponsor asks a reviewer to advise on this claim (requirements v1.1, section 2). The reviewer can then open it, and only it.
export const POST = withPermission("claim.ask_reviewer", async (req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  if (!isClaimId(id)) return json({ error: "not_found" }, 404);
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    return json({ id: await askReviewer(getPool(), { claimId: id, sponsorPersonId: principal.personId, ...parsed.data }) }, 201);
  } catch (e) {
    return domainErrorResponse(e);
  }
});
