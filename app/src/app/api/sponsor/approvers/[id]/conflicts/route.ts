import { z } from "zod";
import { approverErrorResponse } from "@/lib/approver-routes";
import { addConflict, removeConflict } from "@/lib/approvers";
import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";

const add = z.object({ studentPersonId: z.string().uuid(), reason: z.string().max(500) });
const remove = z.object({ studentPersonId: z.string().uuid() });
type Ctx = { params: Promise<{ id: string }> };

// Record a conflict: the approver never gets this student's claims (any open ones go back to round-robin).
export const POST = withPermission("approvers.manage", async (req, { principal }, routeCtx: Ctx) => {
  const { id } = await routeCtx.params;
  const parsed = add.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    await addConflict(getPool(), { sponsorPersonId: principal.personId, approverPersonId: id, ...parsed.data });
    return json({ ok: true }, 201);
  } catch (e) {
    return approverErrorResponse(e);
  }
});

// Remove a conflict.
export const DELETE = withPermission("approvers.manage", async (req, { principal }, routeCtx: Ctx) => {
  const { id } = await routeCtx.params;
  const parsed = remove.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    await removeConflict(getPool(), { sponsorPersonId: principal.personId, approverPersonId: id, studentPersonId: parsed.data.studentPersonId });
    return json({ ok: true });
  } catch (e) {
    return approverErrorResponse(e);
  }
});
