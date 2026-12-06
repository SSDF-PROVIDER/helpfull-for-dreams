import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { domainErrorResponse } from "@/lib/route-errors";
import { sponsorTicket } from "@/lib/tickets";

// One ticket with its messages and the student's name and ID (the opening is audited).
export const GET = withPermission("tickets.handle", async (_req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  if (!z.string().uuid().safeParse(id).success) return json({ error: "not_found" }, 404);
  try {
    return json(await sponsorTicket(getPool(), id, principal.personId));
  } catch (e) {
    return domainErrorResponse(e);
  }
});
