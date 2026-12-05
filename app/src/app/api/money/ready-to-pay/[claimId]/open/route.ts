import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { openForPayment } from "@/lib/payments";
import { domainErrorResponse } from "@/lib/route-errors";

// "I am paying this one": others see "being paid by". Says if someone else had it open.
export const POST = withPermission("money.record_pay_confirm", async (_req, { principal }, routeCtx: { params: Promise<{ claimId: string }> }) => {
  const { claimId } = await routeCtx.params;
  try {
    return json(await openForPayment(getPool(), { claimId, sponsorPersonId: principal.personId }));
  } catch (e) {
    return domainErrorResponse(e);
  }
});
