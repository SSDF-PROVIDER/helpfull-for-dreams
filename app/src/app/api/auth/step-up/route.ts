import { z } from "zod";
import { withSession } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json, requestCtx } from "@/lib/http";
import { stepUp } from "@/lib/staff-auth";

const body = z.object({ code: z.string() });

export const POST = withSession(async (req, principal) => {
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  const ok = await stepUp(getPool(), { sessionId: principal.sessionId!, personId: principal.personId, code: parsed.data.code }, requestCtx(req));
  return ok ? json({ ok: true }) : json({ error: "invalid_code" }, 401);
});
