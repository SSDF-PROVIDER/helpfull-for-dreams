import { z } from "zod";
import { getPool } from "@/lib/db";
import { parseEnv } from "@/lib/env";
import { fallbackVerify } from "@/lib/fallback";
import { json, requestCtx, sameOrigin } from "@/lib/http";

const body = z.object({ applicationToken: z.string().min(10), code: z.string() });

// Public: the application token plus the one-time code.
export async function POST(req: Request) {
  if (!sameOrigin(req, parseEnv().PUBLIC_BASE_URL)) return json({ error: "forbidden" }, 403);
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  const r = await fallbackVerify(getPool(), parsed.data, requestCtx(req));
  return r.ok ? json({ ok: true, status: "pending_review" }) : json({ error: "invalid_code" }, 400);
}
