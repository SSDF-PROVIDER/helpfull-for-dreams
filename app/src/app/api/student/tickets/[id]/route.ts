import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { domainErrorResponse } from "@/lib/route-errors";
import { studentReply, studentTicket } from "@/lib/tickets";

type Ctx = { params: Promise<{ id: string }> };
const body = z.object({ body: z.string().max(2000) });
const isId = (id: string) => z.string().uuid().safeParse(id).success;

// One of the student's tickets, with its messages.
export const GET = withPermission("claim.submit_and_follow", async (_req, { principal }, routeCtx: Ctx) => {
  const { id } = await routeCtx.params;
  if (!isId(id)) return json({ error: "not_found" }, 404);
  try {
    return json(await studentTicket(getPool(), id, principal.personId));
  } catch (e) {
    return domainErrorResponse(e);
  }
});

// The student adds to their ticket (until it is closed).
export const POST = withPermission("claim.submit_and_follow", async (req, { principal }, routeCtx: Ctx) => {
  const { id } = await routeCtx.params;
  if (!isId(id)) return json({ error: "not_found" }, 404);
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    return json(await studentReply(getPool(), { ticketId: id, studentPersonId: principal.personId, body: parsed.data.body }));
  } catch (e) {
    return domainErrorResponse(e);
  }
});
