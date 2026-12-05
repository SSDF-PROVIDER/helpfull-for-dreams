import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { rejectBankDetails } from "@/lib/bank";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { domainErrorResponse } from "@/lib/route-errors";

const body = z.object({ reason: z.string() });

// The details cannot be accepted; the student is told why and enters them again.
export const POST = withPermission("student.view_contact_and_full_bank", async (req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    await rejectBankDetails(getPool(), { versionId: id, sponsorPersonId: principal.personId, reason: parsed.data.reason });
    return json({ ok: true });
  } catch (e) {
    return domainErrorResponse(e);
  }
}, { stepUp: true });
