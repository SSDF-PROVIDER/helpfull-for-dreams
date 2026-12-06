import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { attachEmergencyProof } from "@/lib/emergency";
import { FileError, UPLOAD } from "@/lib/file-check";
import { json, requestCtx } from "@/lib/http";
import { domainErrorResponse } from "@/lib/route-errors";

/** A little room over the file limit for the form's other fields. */
const BODY_LIMIT = UPLOAD.maxBytes + 64 * 1024;

// The student sends proof (a picture or PDF) for their own emergency claim, after submitting and while the time lasts.
export const POST = withPermission("claim.submit_and_follow", async (req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  if (Number(req.headers.get("content-length") ?? 0) > BODY_LIMIT) return domainErrorResponse(new FileError("too_large", "That file is too large", 413));
  const file = (await req.formData().catch(() => null))?.get("file");
  if (!(file instanceof File)) return json({ error: "invalid" }, 400);
  try {
    const r = await attachEmergencyProof(getPool(), { studentPersonId: principal.personId, claimId: id, file: Buffer.from(await file.arrayBuffer()) }, requestCtx(req));
    return json({ documentId: r.documentId, version: r.version, checking: r.scanStatus === "pending" });
  } catch (e) {
    return domainErrorResponse(e);
  }
});
