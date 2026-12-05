import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { domainErrorResponse } from "@/lib/route-errors";
import { cancelStudentReturn } from "@/lib/student-returns";

const body = z.object({ reason: z.string().max(500) });

// The student cancels a return they recorded by mistake, before it is confirmed.
export const POST = withPermission("claim.submit_and_follow", async (req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    await cancelStudentReturn(getPool(), { id, cancelledBy: principal.personId, studentPersonId: principal.personId, reason: parsed.data.reason });
    return json({ ok: true });
  } catch (e) {
    return domainErrorResponse(e);
  }
});
