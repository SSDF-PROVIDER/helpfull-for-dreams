import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { TRANSFER_MODES } from "@/lib/money";
import { recordRefundPaid } from "@/lib/refunds";
import { domainErrorResponse } from "@/lib/route-errors";
import { settleStatements } from "@/lib/statements";

const body = z.object({ utr: z.string().max(40), mode: z.enum(TRANSFER_MODES), paidOn: z.string() });

// An approved refund was paid in net banking: record the UTR.
export const POST = withPermission("money.refund_writeoff_reconcile", async (req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    const pool = getPool();
    await recordRefundPaid(pool, { refundId: id, paidBy: principal.personId, ...parsed.data });
    await settleStatements(pool).catch((e) => console.error("statement re-match after a refund failed", e));
    return json({ ok: true });
  } catch (e) {
    return domainErrorResponse(e);
  }
}, { stepUp: true });
