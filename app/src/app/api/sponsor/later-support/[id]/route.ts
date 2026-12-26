import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { decideLaterSupport } from "@/lib/later-support";
import { domainErrorResponse } from "@/lib/route-errors";

const body = z.object({ decision: z.enum(["approve", "decline", "withdraw"]), note: z.string().max(600).optional() });

// A sponsor approves or declines possible later support (a different sponsor from the proposer, unless there is only one); the proposer may withdraw it.
export const POST = withPermission("money.record_pay_confirm", async (req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    await decideLaterSupport(getPool(), { id, decidedBy: principal.personId, ...parsed.data });
    return json({ ok: true });
  } catch (e) {
    return domainErrorResponse(e);
  }
}, { stepUp: true });
