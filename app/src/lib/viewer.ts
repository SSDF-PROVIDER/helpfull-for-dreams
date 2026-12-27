import type { Pool } from "pg";
import { getClaim } from "./claims";
import { getKeys } from "./crypto";
import type { Keys } from "./crypto";
import { readDocumentVersion } from "./documents";
import { DomainError } from "./domain-error";
import { getFields } from "./personal-data";
import type { RequestCtx } from "./request-context";
import { viewAccessOf } from "./review";
import type { Decider } from "./review";
import { withTransaction } from "./tx";
import { watermarkText, watermarked, WatermarkError } from "./watermark";

/**
 * The watermarked viewer (issue #52, plan v0 section 11). A reviewer opens a claim's document only while the claim is
 * theirs to review (review.ts `viewAccessOf`: the approver it is assigned to, health-cleared for a health claim; a
 * sponsor deciding it; or a reviewer asked to advise on it, never on a health claim). The file is opened only after its virus scan passed, every opening is written to the audit log
 * (documents.ts), and what is sent back is a PDF with the reviewer's name and the time on every page. There is no
 * download: the route serves it inline, never cached, and the viewer page offers no way to save it.
 */
export class ViewerError extends DomainError {
  declare code: "not_found" | "unviewable";
  constructor(code: ViewerError["code"], message: string) { super(code, message, code === "not_found" ? 404 : 422); }
}

export async function openClaimDocument(
  pool: Pool, p: { claimId: string; versionId: string } & Decider, now = new Date(), ctx: RequestCtx = {}, keys: Keys = getKeys(),
): Promise<{ pdf: Uint8Array; version: number }> {
  const { name, role } = await withTransaction(pool, async (db) => {
    const c = await getClaim(db, p.claimId);
    const as = c ? await viewAccessOf(db, c, p) : null; // a reviewer asked to advise on it opens it too
    if (!c || !as) throw new ViewerError("not_found", "This claim is not in your queue");
    const belongs = await db.query(
      "SELECT 1 FROM document_versions v JOIN documents d ON d.id = v.document_id WHERE v.id = $1 AND d.subject_type = 'claim' AND d.subject_id = $2", [p.versionId, c.id]);
    if (belongs.rows.length === 0) throw new ViewerError("not_found", "This document is not part of the claim");
    return { name: (await getFields(db, p.personId, ["name"], keys).catch(() => ({ name: null }))).name, role: as };
  });
  const f = await readDocumentVersion(pool, { versionId: p.versionId, viewer: { personId: p.personId, roles: [role] }, allowedRoles: [role] }, ctx, keys);
  try {
    return { pdf: await watermarked(f.bytes, f.contentType, watermarkText(name, p.personId, now)), version: f.version };
  } catch (e) {
    if (e instanceof WatermarkError) throw new ViewerError("unviewable", e.message);
    throw e;
  }
}
