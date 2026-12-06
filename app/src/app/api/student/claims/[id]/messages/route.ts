import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { isClaimId } from "@/lib/claims";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { claimThread, postClaimMessage } from "@/lib/messages";
import { domainErrorResponse } from "@/lib/route-errors";

type Ctx = { params: Promise<{ id: string }> };
const body = z.object({ body: z.string().max(2000) });

// The message thread on the student's own claim.
export const GET = withPermission("claim.submit_and_follow", async (_req, { principal }, routeCtx: Ctx) => {
  const { id } = await routeCtx.params;
  if (!isClaimId(id)) return json({ error: "not_found" }, 404);
  try {
    return json({ messages: await claimThread(getPool(), id, { kind: "student", personId: principal.personId }) });
  } catch (e) {
    return domainErrorResponse(e);
  }
});

// The student writes on their claim; the approver it is assigned to is told.
export const POST = withPermission("claim.submit_and_follow", async (req, { principal }, routeCtx: Ctx) => {
  const { id } = await routeCtx.params;
  if (!isClaimId(id)) return json({ error: "not_found" }, 404);
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    return json(await postClaimMessage(getPool(), { claimId: id, author: { kind: "student", personId: principal.personId }, body: parsed.data.body }));
  } catch (e) {
    return domainErrorResponse(e);
  }
});
