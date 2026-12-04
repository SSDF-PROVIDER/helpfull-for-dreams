import { z } from "zod";
import { getPool } from "@/lib/db";
import { parseEnv } from "@/lib/env";
import { json, requestCtx, sameOrigin, sessionCookie } from "@/lib/http";
import { signupVerify } from "@/lib/student-auth";

const body = z.object({ signupToken: z.string().min(10), code: z.string() });

// Public: the signup token from step 1 plus the one-time code.
export async function POST(req: Request) {
  const env = parseEnv();
  if (!sameOrigin(req, env.PUBLIC_BASE_URL)) return json({ error: "forbidden" }, 403);
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  const r = await signupVerify(getPool(), parsed.data, requestCtx(req));
  if (!r.ok) return json({ error: "invalid_code" }, 400);
  return json({ ok: true }, 200, { "Set-Cookie": sessionCookie(r.token, env.APP_ENV === "production") });
}
