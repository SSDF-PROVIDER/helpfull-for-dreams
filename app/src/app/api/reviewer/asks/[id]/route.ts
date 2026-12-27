import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { isUuid } from "@/lib/trace-access";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { ADVICE, REVIEW_TEXT, giveAdvice } from "@/lib/reviewers";
import type { Advice } from "@/lib/reviewers";
import { domainErrorResponse } from "@/lib/route-errors";

const body = z.object({ advice: z.enum(Object.keys(ADVICE) as [Advice, ...Advice[]]), note: z.string().max(REVIEW_TEXT.noteMax) });

// A reviewer answers the sponsor's question about a claim, once (requirements v1.1, section 2). It decides nothing.
export const POST = withPermission("claim.advise", async (req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  if (!isUuid(id)) return json({ error: "not_found" }, 404);
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    await giveAdvice(getPool(), { reviewId: id, reviewerPersonId: principal.personId, ...parsed.data });
    return json({ ok: true });
  } catch (e) {
    return domainErrorResponse(e);
  }
});
