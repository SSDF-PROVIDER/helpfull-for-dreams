import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { proposeLaterSupport } from "@/lib/later-support";
import { domainErrorResponse } from "@/lib/route-errors";

const body = z.object({ amountPaise: z.coerce.number().int(), condition: z.string().max(600) });

// A sponsor notes possible later support on an approved claim (requirements v1.1, FR-09). Not a promise; nothing is set aside.
export const POST = withPermission("money.record_pay_confirm", async (req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    return json({ id: await proposeLaterSupport(getPool(), { claimId: id, ...parsed.data, proposedBy: principal.personId }) }, 201);
  } catch (e) {
    return domainErrorResponse(e);
  }
});
