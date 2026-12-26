import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { domainErrorResponse } from "@/lib/route-errors";
import { WELLBEING, requestSupport } from "@/lib/wellbeing";

const body = z.object({ message: z.string().max(WELLBEING.messageMax + 100).default(""), contactBy: z.enum(WELLBEING.contactBy) });

// A student asks privately for someone from the fund to contact them (requirements v1.1, section 7). Only owners read it.
export const POST = withPermission("profile.edit_own", async (req, { principal }) => {
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid", message: "Choose how we may contact you" }, 400);
  try {
    return json({ id: await requestSupport(getPool(), { personId: principal.personId, ...parsed.data }) }, 201);
  } catch (e) {
    return domainErrorResponse(e);
  }
});
