import { z } from "zod";
import { getPool } from "@/lib/db";
import { reportChange } from "@/lib/contact";
import { parseEnv } from "@/lib/env";
import { json, requestCtx, sameOrigin } from "@/lib/http";

const body = z.object({ token: z.string().min(10) });

// Public by necessity: the link in the alert sent to the OLD mobile / email ("Not you? Report").
export async function POST(req: Request) {
  if (!sameOrigin(req, parseEnv().PUBLIC_BASE_URL)) return json({ error: "forbidden" }, 403);
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  const r = await reportChange(getPool(), parsed.data, requestCtx(req));
  return r.ok ? json({ ok: true }) : json({ error: "unknown_link" }, 404);
}
