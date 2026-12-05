import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { CLAIM_FORM_DOCUMENT_KINDS, attachDocument } from "@/lib/claim-form";
import { getPool } from "@/lib/db";
import { FileError, UPLOAD } from "@/lib/file-check";
import { json, requestCtx } from "@/lib/http";
import { domainErrorResponse } from "@/lib/route-errors";

const fields = z.object({ kind: z.enum(CLAIM_FORM_DOCUMENT_KINDS).optional(), documentId: z.string().uuid().optional() });
/** A little room over the file limit for the form's other fields. */
const BODY_LIMIT = UPLOAD.maxBytes + 64 * 1024;

// The student attaches a bill or proof (a picture or PDF) to their draft. It is checked and virus-scanned before it is kept.
export const POST = withPermission("claim.submit_and_follow", async (req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  if (Number(req.headers.get("content-length") ?? 0) > BODY_LIMIT) return domainErrorResponse(new FileError("too_large", "That file is too large", 413));
  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  const parsed = fields.safeParse({ kind: form?.get("kind") || undefined, documentId: form?.get("documentId") || undefined });
  if (!(file instanceof File) || !parsed.success) return json({ error: "invalid" }, 400);
  try {
    const r = await attachDocument(getPool(), { studentPersonId: principal.personId, claimId: id, file: Buffer.from(await file.arrayBuffer()), ...parsed.data }, requestCtx(req));
    return json({ documentId: r.documentId, version: r.version, checking: r.scanStatus === "pending" });
  } catch (e) {
    return domainErrorResponse(e);
  }
});
