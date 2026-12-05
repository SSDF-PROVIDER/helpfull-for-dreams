import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { retryReturned } from "@/lib/payment-returns";
import { domainErrorResponse } from "@/lib/route-errors";

const body = z.object({ note: z.string().max(500) });

// The bank confirmed the same account can be paid again: the claim is ready to pay without new bank details.
export const POST = withPermission("money.record_pay_confirm", async (req, { principal }, routeCtx: { params: Promise<{ claimId: string }> }) => {
  const { claimId } = await routeCtx.params;
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    await retryReturned(getPool(), { claimId, sponsorPersonId: principal.personId, note: parsed.data.note });
    return json({ ok: true });
  } catch (e) {
    return domainErrorResponse(e);
  }
}, { stepUp: true });
