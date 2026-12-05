import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { cancelBatchItem } from "@/lib/payment-batches";
import { domainErrorResponse } from "@/lib/route-errors";

const body = z.object({ reason: z.string().max(500) });

// The bank did not pay this line: the claim goes back on the ready-to-pay list.
export const POST = withPermission("money.record_pay_confirm", async (req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    await cancelBatchItem(getPool(), { itemId: id, cancelledBy: principal.personId, reason: parsed.data.reason });
    return json({ ok: true });
  } catch (e) {
    return domainErrorResponse(e);
  }
}, { stepUp: true });
