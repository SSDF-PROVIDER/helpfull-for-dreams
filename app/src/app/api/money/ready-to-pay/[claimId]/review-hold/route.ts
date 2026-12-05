import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { reviewAccountHold } from "@/lib/payments";
import { domainErrorResponse } from "@/lib/route-errors";

const body = z.object({ note: z.string().max(500) });

// A sponsor has looked into a bank account paid many times recently: this claim may be paid to it.
export const POST = withPermission("money.record_pay_confirm", async (req, { principal }, routeCtx: { params: Promise<{ claimId: string }> }) => {
  const { claimId } = await routeCtx.params;
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    await reviewAccountHold(getPool(), { claimId, sponsorPersonId: principal.personId, note: parsed.data.note });
    return json({ ok: true });
  } catch (e) {
    return domainErrorResponse(e);
  }
}, { stepUp: true });
