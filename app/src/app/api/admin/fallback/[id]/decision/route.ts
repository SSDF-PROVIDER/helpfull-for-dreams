import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { FallbackError, fallbackDecide } from "@/lib/fallback";
import { DomainError } from "@/lib/domain-error";
import { json, requestCtx } from "@/lib/http";

const body = z.object({ decision: z.enum(["approve", "reject"]), reason: z.string().max(500).optional() });

export const POST = withPermission("rolllist.import_and_review_proofs", async (req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    await fallbackDecide(getPool(), { applicationId: id, adminId: principal.personId, ...parsed.data }, requestCtx(req));
    return json({ ok: true });
  } catch (e) {
    if (e instanceof FallbackError) return json({ error: e.code }, e.code === "unknown_application" ? 404 : 400);
    if (e instanceof DomainError) return json({ error: e.code, message: e.message }, e.status); // for example: the file is still being checked
    throw e;
  }
}, { stepUp: true });
