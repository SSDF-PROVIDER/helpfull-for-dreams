import { withPermission } from "@/lib/authz";
import { bankCheckCard } from "@/lib/bank";
import { getPool } from "@/lib/db";
import { json, requestCtx } from "@/lib/http";
import { domainErrorResponse } from "@/lib/route-errors";

// The student's ID card, beside their bank details, only while those wait for the sponsor's check. Every view is audited.
export const GET = withPermission("student.view_proof_image", async (req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  if (!principal.roles.includes("sponsor")) return json({ error: "forbidden" }, 403); // students and admins have their own routes
  const { id } = await routeCtx.params;
  try {
    const f = await bankCheckCard(getPool(), { versionId: id, sponsorPersonId: principal.personId }, requestCtx(req));
    return new Response(new Uint8Array(f.bytes), { headers: { "Content-Type": f.mime, "Cache-Control": "no-store", "Content-Disposition": "inline", "X-Content-Type-Options": "nosniff" } });
  } catch (e) {
    return domainErrorResponse(e);
  }
});
