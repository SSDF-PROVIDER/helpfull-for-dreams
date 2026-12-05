import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { submitDraft } from "@/lib/claim-form";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { domainErrorResponse } from "@/lib/route-errors";

const body = z.object({ declarationVersion: z.string().max(40), accepted: z.boolean() });

// The student accepts the declaration and submits a complete draft. The declaration's version and time are stored with the claim.
export const POST = withPermission("claim.submit_and_follow", async (req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    const c = await submitDraft(getPool(), { claimId: id, studentPersonId: principal.personId, ...parsed.data });
    return json({ id: c.id, ref: c.ref, status: c.status });
  } catch (e) {
    return domainErrorResponse(e);
  }
});
