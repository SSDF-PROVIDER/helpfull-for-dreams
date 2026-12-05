import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { confirmDonation } from "@/lib/donations";
import { json } from "@/lib/http";
import { domainErrorResponse } from "@/lib/route-errors";

// A second person confirms the money reached the bank; only then does it count in the pool.
export const POST = withPermission("money.record_pay_confirm", async (_req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  try {
    await confirmDonation(getPool(), { id, confirmedBy: principal.personId });
    return json({ ok: true });
  } catch (e) {
    return domainErrorResponse(e);
  }
}, { stepUp: true });
