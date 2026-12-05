import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { checkBankDetails } from "@/lib/bank";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { domainErrorResponse } from "@/lib/route-errors";

const body = z.object({ nameMatches: z.boolean(), note: z.string().max(500).optional() });

// The sponsor looked at the photo and added the beneficiary: the name matches (verified) or not (manual review).
export const POST = withPermission("student.view_contact_and_full_bank", async (req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    return json(await checkBankDetails(getPool(), { versionId: id, sponsorPersonId: principal.personId, ...parsed.data }));
  } catch (e) {
    return domainErrorResponse(e);
  }
}, { stepUp: true });
