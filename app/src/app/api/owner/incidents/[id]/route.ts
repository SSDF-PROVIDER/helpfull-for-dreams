import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { isUuid } from "@/lib/trace-access";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { INCIDENT_TEXT, addIncidentNote } from "@/lib/incidents";
import { domainErrorResponse } from "@/lib/route-errors";

const body = z.object({ note: z.string().max(INCIDENT_TEXT.noteMax), statusTo: z.union([z.enum(["in_progress", "closed"]), z.literal("")]).optional() });

// An owner records what they did about an incident, and may move it on (requirements v1.1, FR-15).
export const POST = withPermission("incident.handle", async (req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  if (!isUuid(id)) return json({ error: "not_found" }, 404);
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    await addIncidentNote(getPool(), { id, ownerPersonId: principal.personId, note: parsed.data.note, statusTo: parsed.data.statusTo || undefined });
    return json({ ok: true });
  } catch (e) {
    return domainErrorResponse(e);
  }
});
