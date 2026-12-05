import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { FallbackError, fallbackImage } from "@/lib/fallback";
import { DomainError } from "@/lib/domain-error";
import { json, requestCtx } from "@/lib/http";

// The image can be opened only while the application waits for review. Every view is audited.
export const GET = withPermission("rolllist.import_and_review_proofs", async (req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  try {
    const { bytes, mime } = await fallbackImage(getPool(), { applicationId: id, adminId: principal.personId }, requestCtx(req));
    return new Response(new Uint8Array(bytes), { headers: { "Content-Type": mime, "Cache-Control": "no-store", "Content-Disposition": "inline", "X-Content-Type-Options": "nosniff" } });
  } catch (e) {
    if (e instanceof FallbackError) return json({ error: e.code }, e.code === "unknown_application" ? 404 : 410);
    if (e instanceof DomainError) return json({ error: e.code, message: e.message }, e.status); // for example: the file is still being checked
    throw e;
  }
}, { stepUp: true });
