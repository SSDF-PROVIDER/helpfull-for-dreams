import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { verifyContactChange } from "@/lib/contact";
import { getPool } from "@/lib/db";
import { json, requestCtx } from "@/lib/http";

const body = z.object({ code: z.string() });

export const POST = withPermission("profile.edit_own", async (req, { principal }) => {
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  const r = await verifyContactChange(getPool(), { personId: principal.personId, code: parsed.data.code }, requestCtx(req));
  return r.ok ? json({ ok: true, applyAfter: r.applyAfter }) : json({ error: "invalid_code" }, 400);
});
