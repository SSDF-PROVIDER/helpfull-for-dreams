import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { confirmPayment } from "@/lib/payments";
import { domainErrorResponse } from "@/lib/route-errors";

// A second person confirms the money left the trust account. The person who paid cannot.
export const POST = withPermission("money.record_pay_confirm", async (_req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  try {
    await confirmPayment(getPool(), { paymentId: id, confirmedBy: principal.personId });
    return json({ ok: true });
  } catch (e) {
    return domainErrorResponse(e);
  }
}, { stepUp: true });
