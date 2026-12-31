import { z } from "zod";
import { getPool } from "@/lib/db";
import { parseEnv } from "@/lib/env";
import { json, requestCtx, sameOrigin } from "@/lib/http";
import { StudentAuthError, forgotReset } from "@/lib/student-auth";

const body = z.object({ studentId: z.string().min(1).max(40), code: z.string(), newPassword: z.string().max(200) });

// Public: the one-time code is the credential.
export async function POST(req: Request) {
  if (!sameOrigin(req, parseEnv().PUBLIC_BASE_URL)) return json({ error: "forbidden" }, 403);
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    return (await forgotReset(getPool(), parsed.data, requestCtx(req))) ? json({ ok: true }) : json({ error: "invalid_code" }, 400);
  } catch (e) {
    if (e instanceof StudentAuthError) return json({ error: e.code, details: e.details }, e.status);
    throw e;
  }
}
