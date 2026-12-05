import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json, requestCtx } from "@/lib/http";
import { currentPause, dailyLimit, pausePayments } from "@/lib/payment-safety";
import { domainErrorResponse } from "@/lib/route-errors";

// Whether payments are paused, and how much of today's limit is left.
export const GET = withPermission("money.record_pay_confirm", async () => {
  const db = getPool();
  return json({ pause: await currentPause(db), today: await dailyLimit(db) });
});

const body = z.object({ reason: z.string().max(500) });

// Any one sponsor stops all payments at once. Resuming needs two sponsors (POST /api/money/pause/resume, then approve).
export const POST = withPermission("payments.pause", async (req, { principal }) => {
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    return json(await pausePayments(getPool(), { sponsorPersonId: principal.personId, reason: parsed.data.reason }, requestCtx(req)));
  } catch (e) {
    return domainErrorResponse(e);
  }
}, { stepUp: true });
