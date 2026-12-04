import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json, requestCtx } from "@/lib/http";
import { RollListError, confirmImport } from "@/lib/roll-list";

const body = z.object({ batchId: z.string().uuid(), reason: z.string().max(500).optional() });

export const POST = withPermission("rolllist.import_and_review_proofs", async (req, { principal }) => {
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    return json(await confirmImport(getPool(), { ...parsed.data, confirmedBy: principal.personId }, requestCtx(req)));
  } catch (e) {
    if (e instanceof RollListError) return json({ error: e.code, message: e.message }, 400);
    throw e;
  }
}, { stepUp: true });
