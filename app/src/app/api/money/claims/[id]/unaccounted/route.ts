import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { decideUnaccounted } from "@/lib/recovery";
import { domainErrorResponse } from "@/lib/route-errors";

const body = z.object({ method: z.enum(["return", "deduct"]) });

// After day 45: the student returns the money, or it is deducted from their next payment (not for a student who has left).
export const POST = withPermission("money.record_pay_confirm", async (req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    return json(await decideUnaccounted(getPool(), { claimId: id, sponsorPersonId: principal.personId, method: parsed.data.method }));
  } catch (e) {
    return domainErrorResponse(e);
  }
});
