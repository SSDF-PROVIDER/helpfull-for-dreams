import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { domainErrorResponse } from "@/lib/route-errors";
import { myTickets, openHelpTicket } from "@/lib/tickets";

const body = z.object({ subject: z.string().max(200), body: z.string().max(2000), claimId: z.string().uuid().optional() });

// The student's own tickets.
export const GET = withPermission("claim.submit_and_follow", async (_req, { principal }) => json({ tickets: await myTickets(getPool(), principal.personId) }));

// The student opens a help ticket, linked to one of their claims when sent from the claim's Help button.
export const POST = withPermission("claim.submit_and_follow", async (req, { principal }) => {
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    return json(await openHelpTicket(getPool(), { studentPersonId: principal.personId, ...parsed.data }), 201);
  } catch (e) {
    return domainErrorResponse(e);
  }
});
