import { z } from "zod";
import { parseEnv } from "@/lib/env";
import { clientIp, json, requestCtx, sameOrigin } from "@/lib/http";
import { getPool } from "@/lib/db";
import { allowRate } from "@/lib/rate-limit";
import { AuthError, confirmTotp } from "@/lib/staff-auth";

const body = z.object({ token: z.string().min(10), code: z.string() });

// Public: the one-time invite token is the credential.
export async function POST(req: Request) {
  if (!sameOrigin(req, parseEnv().PUBLIC_BASE_URL)) return json({ error: "forbidden" }, 403);
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  if (!(await allowRate(getPool(), "inviteSetupPerIp", clientIp(req)))) return json({ error: "rate_limited" }, 429);
  try {
    const r = await confirmTotp(getPool(), parsed.data, requestCtx(req));
    return json({ ok: true, roles: r.roles });
  } catch (e) {
    if (e instanceof AuthError) return json({ error: e.code }, e.status);
    throw e;
  }
}
