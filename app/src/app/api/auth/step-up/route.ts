import { z } from "zod";
import { withSession } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { parseEnv } from "@/lib/env";
import { clearSessionCookie, json, requestCtx } from "@/lib/http";
import { stepUp } from "@/lib/staff-auth";

const body = z.object({ code: z.string() });

export const POST = withSession(async (req, principal) => {
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  const result = await stepUp(getPool(), { sessionId: principal.sessionId!, personId: principal.personId, code: parsed.data.code }, requestCtx(req));
  switch (result) {
    case "ok": return json({ ok: true });
    case "invalid_code": return json({ error: "invalid_code" }, 401);
    case "locked": return json({ error: "rate_limited" }, 429);
    case "signed_out": return json({ error: "unauthenticated" }, 401, { "Set-Cookie": clearSessionCookie(parseEnv().APP_ENV === "production") });
  }
});
