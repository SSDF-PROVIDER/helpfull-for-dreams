import { z } from "zod";
import { getPool } from "@/lib/db";
import { parseEnv } from "@/lib/env";
import { proofSignupVerify } from "@/lib/fallback";
import { json, requestCtx, sameOrigin, sessionCookie } from "@/lib/http";

const body = z.object({ applicationToken: z.string().min(10), code: z.string() });

// Public: the application token plus the one-time code. The right code opens the account and signs the student in.
export async function POST(req: Request) {
  const env = parseEnv();
  if (!sameOrigin(req, env.PUBLIC_BASE_URL)) return json({ error: "forbidden" }, 403);
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  const r = await proofSignupVerify(getPool(), parsed.data, requestCtx(req));
  if (!r.ok) return json({ error: "invalid_code" }, 400);
  if (!r.joined) return json({ ok: true, status: "pending_review" });
  return json({ ok: true, status: "joined" }, 200, { "Set-Cookie": sessionCookie(r.token, env.APP_ENV === "production") });
}
