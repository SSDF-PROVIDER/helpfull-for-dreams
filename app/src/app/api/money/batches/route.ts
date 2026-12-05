import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json, requestCtx } from "@/lib/http";
import { BATCH_FORMATS, BATCH_MODES, MAX_BATCH_ITEMS, exportBatch, listBatches } from "@/lib/payment-batches";
import { domainErrorResponse } from "@/lib/route-errors";

const body = z.object({
  claimIds: z.array(z.string().uuid()).min(1).max(MAX_BATCH_ITEMS),
  mode: z.enum(BATCH_MODES),
  fromAccount: z.string().max(60),
  format: z.string().max(40).optional(),
});

// Payment batches, newest first, with each line's state; and the file layouts on offer.
export const GET = withPermission("money.record_pay_confirm", async () =>
  json({ batches: await listBatches(getPool()), formats: Object.entries(BATCH_FORMATS).map(([id, f]) => ({ id, description: f.description })) }));

// Make a batch from the selected ready-to-pay claims (all or nothing), then download its file.
export const POST = withPermission("money.record_pay_confirm", async (req, { principal }) => {
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    return json(await exportBatch(getPool(), { sponsorPersonId: principal.personId, ...parsed.data }, requestCtx(req)), 201);
  } catch (e) {
    return domainErrorResponse(e);
  }
}, { stepUp: true });
