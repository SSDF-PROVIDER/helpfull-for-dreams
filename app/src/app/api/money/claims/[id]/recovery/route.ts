import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { decideRecovery } from "@/lib/bill-checks";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { domainErrorResponse } from "@/lib/route-errors";

const body = z.object({ method: z.enum(["return", "deduct"]) });

// A sponsor decides how a spent-less advance's unused money comes back: the student returns it, or it is deducted from their next payment.
export const POST = withPermission("money.record_pay_confirm", async (req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    return json(await decideRecovery(getPool(), { claimId: id, sponsorPersonId: principal.personId, method: parsed.data.method }));
  } catch (e) {
    return domainErrorResponse(e);
  }
});
