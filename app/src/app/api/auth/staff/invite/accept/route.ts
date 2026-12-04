import { z } from "zod";
import { parseEnv } from "@/lib/env";
import { json, requestCtx, sameOrigin } from "@/lib/http";
import { getPool } from "@/lib/db";
import { AuthError, acceptInvite } from "@/lib/staff-auth";

const body = z.object({ token: z.string().min(10), password: z.string() });

// Public: the one-time invite token is the credential.
export async function POST(req: Request) {
  if (!sameOrigin(req, parseEnv().PUBLIC_BASE_URL)) return json({ error: "forbidden" }, 403);
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    return json(await acceptInvite(getPool(), parsed.data, requestCtx(req)));
  } catch (e) {
    if (e instanceof AuthError) return json({ error: e.code, details: e.details }, 400);
    throw e;
  }
}
