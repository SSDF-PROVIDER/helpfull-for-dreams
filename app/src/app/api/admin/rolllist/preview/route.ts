import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json, requestCtx } from "@/lib/http";
import { RollListError, previewImport } from "@/lib/roll-list";

const MAX_BYTES = 5 * 1024 * 1024;

// Admin uploads the college CSV (request body is the CSV text). Nothing is applied until confirm.
export const POST = withPermission("rolllist.import_and_review_proofs", async (req, { principal }) => {
  const csv = await req.text();
  if (csv.length > MAX_BYTES) return json({ error: "file_too_large" }, 413);
  try {
    return json(await previewImport(getPool(), { csv, uploadedBy: principal.personId }, requestCtx(req)));
  } catch (e) {
    if (e instanceof RollListError) return json({ error: e.code, message: e.message }, 400);
    throw e;
  }
}, { stepUp: true });
