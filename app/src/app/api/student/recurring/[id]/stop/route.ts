import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { stopRecurring } from "@/lib/recurring";
import { domainErrorResponse } from "@/lib/route-errors";

// The student turns a monthly repeat off.
export const POST = withPermission("claim.submit_and_follow", async (_req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  try {
    await stopRecurring(getPool(), { studentPersonId: principal.personId, recurringId: id });
    return json({ ok: true });
  } catch (e) {
    return domainErrorResponse(e);
  }
});
