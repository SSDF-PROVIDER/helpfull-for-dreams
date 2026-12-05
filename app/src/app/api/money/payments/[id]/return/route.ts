import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json, requestCtx } from "@/lib/http";
import { recordReturn } from "@/lib/payment-returns";
import { domainErrorResponse } from "@/lib/route-errors";

const body = z.object({ reason: z.string().max(500), returnedOn: z.string().max(10) });

// The bank sent a payment back: it is reversed, the claim's money stays set aside, and the student is told.
export const POST = withPermission("money.record_pay_confirm", async (req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    return json(await recordReturn(getPool(), { paymentId: id, returnedBy: principal.personId, ...parsed.data }, requestCtx(req)));
  } catch (e) {
    return domainErrorResponse(e);
  }
}, { stepUp: true });
