import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { donationReceipt } from "@/lib/donations";
import { parseEnv } from "@/lib/env";
import { domainErrorResponse } from "@/lib/route-errors";

// The receipt PDF for a confirmed donation. The 80G wording appears only when TRUST_80G_REGISTRATION is set.
export const GET = withPermission("money.record_pay_confirm", async (_req, _ctx, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  const env = parseEnv();
  try {
    const r = await donationReceipt(getPool(), id, { name: env.TRUST_NAME ?? "SSDF", address: env.TRUST_ADDRESS, pan: env.TRUST_PAN, registration80G: env.TRUST_80G_REGISTRATION });
    return new Response(new Uint8Array(r.pdf), {
      headers: { "content-type": "application/pdf", "content-disposition": `attachment; filename="${r.filename}"`, "cache-control": "no-store" },
    });
  } catch (e) {
    return domainErrorResponse(e);
  }
});
