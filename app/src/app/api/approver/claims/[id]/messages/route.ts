import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { isClaimId } from "@/lib/claims";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { claimThread, postClaimMessage } from "@/lib/messages";
import { domainErrorResponse } from "@/lib/route-errors";

type Ctx = { params: Promise<{ id: string }> };
const body = z.object({ body: z.string().max(2000) });

// The claim's message thread, for whoever reviews it (approvers never see the student's mobile or email: this is how they write).
export const GET = withPermission("claim.decide", async (_req, { principal }, routeCtx: Ctx) => {
  const { id } = await routeCtx.params;
  if (!isClaimId(id)) return json({ error: "not_found" }, 404);
  try {
    return json({ messages: await claimThread(getPool(), id, { kind: "staff", personId: principal.personId, roles: principal.roles }) });
  } catch (e) {
    return domainErrorResponse(e);
  }
});

// The reviewer writes to the student, who is told in the app and by email.
export const POST = withPermission("claim.decide", async (req, { principal }, routeCtx: Ctx) => {
  const { id } = await routeCtx.params;
  if (!isClaimId(id)) return json({ error: "not_found" }, 404);
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    return json(await postClaimMessage(getPool(), { claimId: id, author: { kind: "staff", personId: principal.personId, roles: principal.roles }, body: parsed.data.body }));
  } catch (e) {
    return domainErrorResponse(e);
  }
});
