import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { requestRefund } from "@/lib/refunds";
import { domainErrorResponse } from "@/lib/route-errors";

const body = z.discriminatedUnion("type", [
  z.object({ type: z.literal("refund"), amountPaise: z.number().int(), reason: z.string().max(500) }),
  z.object({ type: z.literal("reversal"), reason: z.string().max(500) }),
]);

// Refund a confirmed donation to the donor, or reverse one a person confirmed by mistake. Above the refund threshold
// this returns { done: false, pendingId } and a second sponsor approves it.
export const POST = withPermission("money.refund_writeoff_reconcile", async (req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    const out = await requestRefund(getPool(), { ...parsed.data, donationId: id, requestedBy: principal.personId });
    return json(out, out.done ? 201 : 202);
  } catch (e) {
    return domainErrorResponse(e);
  }
}, { stepUp: true });
