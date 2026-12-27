import { withPermission } from "@/lib/authz";
import { isClaimId } from "@/lib/claims";
import { getPool } from "@/lib/db";
import { json, requestCtx } from "@/lib/http";
import { domainErrorResponse } from "@/lib/route-errors";
import { openClaimDocument } from "@/lib/viewer";

// A claim document for whoever decides it, or a reviewer asked to advise on it: a PDF with their name and the time on every page, shown inline and never cached.
// Only after the virus scan passed; every opening is audited.
export const GET = withPermission("claim.open_assigned", async (req, { principal }, routeCtx: { params: Promise<{ id: string; versionId: string }> }) => {
  const { id, versionId } = await routeCtx.params;
  if (!isClaimId(id) || !isClaimId(versionId)) return json({ error: "not_found" }, 404);
  try {
    const f = await openClaimDocument(getPool(), { claimId: id, versionId, personId: principal.personId, roles: principal.roles }, new Date(), requestCtx(req));
    return new Response(new Uint8Array(f.pdf), {
      headers: {
        "content-type": "application/pdf",
        "content-disposition": "inline",
        "cache-control": "no-store, private",
        "x-content-type-options": "nosniff",
      },
    });
  } catch (e) {
    return domainErrorResponse(e);
  }
});
