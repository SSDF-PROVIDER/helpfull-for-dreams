import { z } from "zod";
import { withSession } from "@/lib/authz";
import { acceptConfidentiality } from "@/lib/confidentiality";
import { getPool } from "@/lib/db";
import { json, requestCtx } from "@/lib/http";
import { domainErrorResponse } from "@/lib/route-errors";

const body = z.object({ version: z.string().max(40), accepted: z.boolean() });

// An approver accepts the confidentiality agreement in force. Open to any signed-in person so the check happens in one place (the
// lib refuses anyone who is not an approver); every other approver action waits for this (see withPermission).
export const POST = withSession(async (req, principal) => {
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    const r = await acceptConfidentiality(getPool(), { personId: principal.personId, roles: principal.roles, ...parsed.data, ip: requestCtx(req).ip }, new Date());
    return json({ version: r.version, acceptedAt: r.acceptedAt });
  } catch (e) {
    return domainErrorResponse(e);
  }
});
