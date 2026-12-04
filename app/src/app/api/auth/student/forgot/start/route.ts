import { z } from "zod";
import { getPool } from "@/lib/db";
import { parseEnv } from "@/lib/env";
import { json, requestCtx, sameOrigin } from "@/lib/http";
import { forgotStart } from "@/lib/student-auth";

const body = z.object({ studentId: z.string().min(1).max(40) });

// Public. Always answers the same, so it cannot be used to find out who is a student.
export async function POST(req: Request) {
  if (!sameOrigin(req, parseEnv().PUBLIC_BASE_URL)) return json({ error: "forbidden" }, 403);
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  await forgotStart(getPool(), parsed.data, requestCtx(req));
  return json({ ok: true });
}
