import { withSession } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { parseEnv } from "@/lib/env";
import { clearSessionCookie, json, requestCtx } from "@/lib/http";
import { logout } from "@/lib/staff-auth";

export const POST = withSession(async (req, principal) => {
  await logout(getPool(), principal.sessionId!, principal.personId, requestCtx(req));
  return json({ ok: true }, 200, { "Set-Cookie": clearSessionCookie(parseEnv().APP_ENV === "production") });
});
