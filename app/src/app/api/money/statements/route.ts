import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json, requestCtx } from "@/lib/http";
import { domainErrorResponse } from "@/lib/route-errors";
import { importStatement, statementOverview } from "@/lib/statements";

// The latest statement, whether it reconciles, and the lines still to resolve (unmatched debits and credits).
export const GET = withPermission("money.record_pay_confirm", async () => json(await statementOverview(getPool())));

// Upload the trust account's statement: multipart form with "file", the CSV from net banking.
export const POST = withPermission("money.record_pay_confirm", async (req, { principal }) => {
  let file: FormDataEntryValue | null = null;
  try { file = (await req.formData()).get("file"); } catch { return json({ error: "invalid" }, 400); }
  if (!(file instanceof File)) return json({ error: "invalid" }, 400);
  try {
    return json(await importStatement(getPool(), { file: Buffer.from(await file.arrayBuffer()), uploadedBy: principal.personId }, requestCtx(req)), 201);
  } catch (e) {
    return domainErrorResponse(e);
  }
}, { stepUp: true });
