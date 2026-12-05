import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { domainErrorResponse } from "@/lib/route-errors";
import { confirmStudentReturn } from "@/lib/student-returns";

// A sponsor confirms a student's return reached the trust account; the money is back in the pool.
export const POST = withPermission("money.record_pay_confirm", async (_req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  try {
    await confirmStudentReturn(getPool(), { id, confirmedBy: principal.personId });
    return json({ ok: true });
  } catch (e) {
    return domainErrorResponse(e);
  }
}, { stepUp: true });
