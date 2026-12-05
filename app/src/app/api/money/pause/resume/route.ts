import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { requestResume } from "@/lib/payment-safety";
import { domainErrorResponse } from "@/lib/route-errors";

const body = z.object({ reason: z.string().max(500) });

// A sponsor asks to resume payments. A different sponsor approves it (POST /api/approvals/{id}/approve).
export const POST = withPermission("payments.resume", async (req, { principal }) => {
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    return json({ actionId: await requestResume(getPool(), { sponsorPersonId: principal.personId, reason: parsed.data.reason }) });
  } catch (e) {
    return domainErrorResponse(e);
  }
}, { stepUp: true });
