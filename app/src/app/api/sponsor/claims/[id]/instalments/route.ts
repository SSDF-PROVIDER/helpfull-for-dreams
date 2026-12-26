import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { changeInstalmentDate } from "@/lib/instalments";
import { domainErrorResponse } from "@/lib/route-errors";

const body = z.object({ partNo: z.coerce.number().int(), dueOn: z.string().max(10), reason: z.string().max(400) });

// The institute moved one of its dates: a sponsor records the new date and why (requirements v1.1, FR-07).
export const POST = withPermission("money.record_pay_confirm", async (req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    await changeInstalmentDate(getPool(), { claimId: id, ...parsed.data, changedBy: principal.personId });
    return json({ ok: true });
  } catch (e) {
    return domainErrorResponse(e);
  }
});
