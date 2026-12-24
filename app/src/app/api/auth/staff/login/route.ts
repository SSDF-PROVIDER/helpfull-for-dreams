import { z } from "zod";
import { parseEnv } from "@/lib/env";
import { clearSessionCookie, json, requestCtx, sameOrigin, sessionCookie } from "@/lib/http";
import { getPool } from "@/lib/db";
import { login } from "@/lib/staff-auth";

const body = z.object({ email: z.string().min(3), password: z.string().min(1), totp: z.string() });

// Public by necessity. Protected by: password + authenticator code, lockout, per-address rate limit.
export async function POST(req: Request) {
  const env = parseEnv();
  if (!sameOrigin(req, env.PUBLIC_BASE_URL)) return json({ error: "forbidden" }, 403);
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  const r = await login(getPool(), parsed.data, requestCtx(req));
  if (!r.ok) return json({ error: "staff_sign_in_failed" }, 401, { "Set-Cookie": clearSessionCookie(env.APP_ENV === "production") });
  return json({ ok: true, roles: r.roles }, 200, { "Set-Cookie": sessionCookie(r.token, env.APP_ENV === "production") });
}
