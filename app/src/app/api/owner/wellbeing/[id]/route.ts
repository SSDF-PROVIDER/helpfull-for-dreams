import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { domainErrorResponse } from "@/lib/route-errors";
import { markSupportRequest } from "@/lib/wellbeing";

const body = z.object({ status: z.enum(["contacted", "closed"]) });

// An owner marks a well-being request contacted or closed. What was said is not stored.
export const POST = withPermission("wellbeing.handle", async (req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    await markSupportRequest(getPool(), { id, ownerPersonId: principal.personId, status: parsed.data.status });
    return json({ ok: true });
  } catch (e) {
    return domainErrorResponse(e);
  }
});
