import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { attachment, requestCtx } from "@/lib/http";
import { batchFile } from "@/lib/payment-batches";
import { domainErrorResponse } from "@/lib/route-errors";

// The bank file to upload in net banking. It holds full account numbers: every download is audited.
export const GET = withPermission("money.record_pay_confirm", async (req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  try {
    const f = await batchFile(getPool(), { batchId: id, viewer: principal.personId }, requestCtx(req));
    return attachment(f.body, f.contentType, f.filename);
  } catch (e) {
    return domainErrorResponse(e);
  }
}, { stepUp: true });
