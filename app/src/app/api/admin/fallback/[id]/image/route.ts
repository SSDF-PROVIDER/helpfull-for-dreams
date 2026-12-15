import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { FallbackError, fallbackImage } from "@/lib/fallback";
import { domainErrorResponse } from "@/lib/route-errors";
import { json, requestCtx } from "@/lib/http";

// Open while the application waits for review, or while the card of a student who joined is kept. Every view is audited.
export const GET = withPermission("rolllist.import_and_review_proofs", async (req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  try {
    const { bytes, mime } = await fallbackImage(getPool(), { applicationId: id, adminId: principal.personId }, requestCtx(req));
    return new Response(new Uint8Array(bytes), { headers: { "Content-Type": mime, "Cache-Control": "no-store", "Content-Disposition": "inline", "X-Content-Type-Options": "nosniff" } });
  } catch (e) {
    if (e instanceof FallbackError) return json({ error: e.code }, e.code === "unknown_application" ? 404 : 410);
    return domainErrorResponse(e); // for example: the file is still being checked
  }
}, { stepUp: true });
