import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { noteFollowUp } from "@/lib/recovery";
import { domainErrorResponse } from "@/lib/route-errors";

const body = z.object({ message: z.string().max(500).optional(), outcome: z.string().max(500).optional() });

// Money not accounted for (day 30 on): a message to the student, what came of it for the timeline, or both.
export const POST = withPermission("bill.verify", async (req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    const role = principal.roles.includes("approver") ? "approver" : "sponsor";
    await noteFollowUp(getPool(), { claimId: id, by: { personId: principal.personId, role }, ...parsed.data });
    return json({ ok: true });
  } catch (e) {
    return domainErrorResponse(e);
  }
});
