import { z } from "zod";
import { approverErrorResponse } from "@/lib/approver-routes";
import { listApprovers, proposeApprover } from "@/lib/approvers";
import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";

const body = z.object({
  name: z.string().max(120), email: z.string().max(200), limitPaise: z.number().int(), dailyCapPaise: z.number().int().optional(), healthCleared: z.boolean().optional(),
});

// Sponsors: every approver, with their limit, daily cap, status, term, open claims and what they approved today.
export const GET = withPermission("approvers.manage", async () => json({ approvers: await listApprovers(getPool()) }));

// A sponsor proposes a new approver; a second sponsor approves (POST /api/approvals/{id}/approve), which issues the invite.
export const POST = withPermission("approvers.manage", async (req, { principal }) => {
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    return json({ pendingId: await proposeApprover(getPool(), { proposedBy: principal.personId, ...parsed.data }) }, 202);
  } catch (e) {
    return approverErrorResponse(e);
  }
}, { stepUp: true });
