import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { extendBill } from "@/lib/bill-checks";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { domainErrorResponse } from "@/lib/route-errors";

const body = z.object({ reason: z.string().max(500) });

// The one extension of an advance's bill (at most 7 days [default]), with a reason.
export const POST = withPermission("bill.verify", async (req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    const role = principal.roles.includes("approver") ? "approver" : "sponsor";
    return json(await extendBill(getPool(), { claimId: id, by: { personId: principal.personId, role }, reason: parsed.data.reason }));
  } catch (e) {
    return domainErrorResponse(e);
  }
});
