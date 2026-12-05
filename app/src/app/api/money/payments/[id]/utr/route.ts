import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { domainErrorResponse } from "@/lib/route-errors";
import { correctPaymentUtr } from "@/lib/statements";

const body = z.object({ utr: z.string().max(40), reason: z.string().max(500) });

// The person who recorded a payment corrects a typo in its UTR (audited); the bank statement can then match it.
export const POST = withPermission("money.record_pay_confirm", async (req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    return json(await correctPaymentUtr(getPool(), { paymentId: id, correctedBy: principal.personId, ...parsed.data }));
  } catch (e) {
    return domainErrorResponse(e);
  }
}, { stepUp: true });
