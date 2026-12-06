import { z } from "zod";
import { approverErrorResponse } from "@/lib/approver-routes";
import { changeApprover } from "@/lib/approvers";
import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";

const body = z.object({
  changes: z.object({ limitPaise: z.number().int().optional(), dailyCapPaise: z.number().int().optional(), healthCleared: z.boolean().optional(), renewTerm: z.boolean().optional() }),
  reason: z.string().max(500),
});

// Change an approver's limit, daily cap, health clearance or term. Narrowing applies at once (200); widening waits for a second sponsor (202).
export const POST = withPermission("approvers.manage", async (req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    const r = await changeApprover(getPool(), { sponsorPersonId: principal.personId, approverPersonId: id, ...parsed.data });
    return json(r, r.done ? 200 : 202);
  } catch (e) {
    return approverErrorResponse(e);
  }
}, { stepUp: true });
