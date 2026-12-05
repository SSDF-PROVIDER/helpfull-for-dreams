import { withPermission } from "@/lib/authz";
import { proofVersionId } from "@/lib/bank";
import { getPool } from "@/lib/db";
import { readDocumentVersion } from "@/lib/documents";
import { requestCtx } from "@/lib/http";
import { domainErrorResponse } from "@/lib/route-errors";

// The passbook or cheque photo, for the sponsor's check. Only after the virus scan passes; every view is audited.
export const GET = withPermission("student.view_contact_and_full_bank", async (req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  try {
    const db = getPool();
    const f = await readDocumentVersion(db, { versionId: await proofVersionId(db, id), viewer: { personId: principal.personId, roles: principal.roles }, allowedRoles: ["sponsor"] }, requestCtx(req));
    return new Response(new Uint8Array(f.bytes), { headers: { "content-type": f.contentType, "cache-control": "no-store", "content-disposition": "inline" } });
  } catch (e) {
    return domainErrorResponse(e);
  }
});
