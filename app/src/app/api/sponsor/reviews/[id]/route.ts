import { withPermission } from "@/lib/authz";
import { isUuid } from "@/lib/trace-access";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { withdrawAsk } from "@/lib/reviewers";
import { domainErrorResponse } from "@/lib/route-errors";

// A sponsor withdraws a question a reviewer has not answered yet; the reviewer can no longer open the claim.
export const DELETE = withPermission("claim.ask_reviewer", async (_req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  if (!isUuid(id)) return json({ error: "not_found" }, 404);
  try {
    await withdrawAsk(getPool(), { reviewId: id, sponsorPersonId: principal.personId });
    return json({ ok: true });
  } catch (e) {
    return domainErrorResponse(e);
  }
});
