import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { domainErrorResponse } from "@/lib/route-errors";
import { closeTicket } from "@/lib/tickets";

const body = z.object({ body: z.string().max(2000).optional() });

// A sponsor closes the ticket, with a last word to the student if they like.
export const POST = withPermission("tickets.handle", async (req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  if (!z.string().uuid().safeParse(id).success) return json({ error: "not_found" }, 404);
  const parsed = body.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    return json(await closeTicket(getPool(), { ticketId: id, sponsorPersonId: principal.personId, body: parsed.data.body }));
  } catch (e) {
    return domainErrorResponse(e);
  }
});
