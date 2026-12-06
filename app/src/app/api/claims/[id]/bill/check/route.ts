import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { checkBill } from "@/lib/bill-checks";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { domainErrorResponse } from "@/lib/route-errors";

const body = z.union([
  z.object({ billPaise: z.number().int().positive(), note: z.string().max(500).optional() }),
  z.object({ mismatch: z.literal(true), note: z.string().max(500) }),
]);

// An approver or sponsor compares an advance's bill with what was paid: the amount on the bill, or a mismatch with what is wrong.
export const POST = withPermission("bill.verify", async (req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    const role = principal.roles.includes("approver") ? "approver" : "sponsor";
    return json(await checkBill(getPool(), { claimId: id, checker: { personId: principal.personId, role }, ...parsed.data }));
  } catch (e) {
    return domainErrorResponse(e);
  }
});
