import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { INCIDENT_KINDS, INCIDENT_TEXT, reportIncident } from "@/lib/incidents";
import type { IncidentKind } from "@/lib/incidents";
import { domainErrorResponse } from "@/lib/route-errors";

const body = z.object({ kind: z.enum(Object.keys(INCIDENT_KINDS) as [IncidentKind, ...IncidentKind[]]), report: z.string().max(INCIDENT_TEXT.reportMax) });

// Anyone signed in reports an incident (requirements v1.1, FR-15). Only the owners read it; it is not part of any claim.
export const POST = withPermission("incident.report", async (req, { principal }) => {
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    const reporterRole = principal.roles.includes("student") ? "student" : "staff";
    return json({ id: await reportIncident(getPool(), { personId: principal.personId, reporterRole, ...parsed.data }) }, 201);
  } catch (e) {
    return domainErrorResponse(e);
  }
});
