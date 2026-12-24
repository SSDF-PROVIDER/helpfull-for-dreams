import { z } from "zod";
import { getPool } from "@/lib/db";
import { parseEnv } from "@/lib/env";
import { json, requestCtx, sameOrigin, sessionCookie } from "@/lib/http";
import { studentLogin } from "@/lib/student-auth";

const body = z.object({ studentId: z.string().min(1).max(40), password: z.string().min(1).max(200) });

// Public by necessity: password, lockout and rate limits are the protection.
export async function POST(req: Request) {
  const env = parseEnv();
  if (!sameOrigin(req, env.PUBLIC_BASE_URL)) return json({ error: "forbidden" }, 403);
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  const r = await studentLogin(getPool(), parsed.data, requestCtx(req));
  if (!r.ok) return json({ error: "student_sign_in_failed" }, 401);
  return json({ ok: true }, 200, { "Set-Cookie": sessionCookie(r.token, env.APP_ENV === "production") });
}
