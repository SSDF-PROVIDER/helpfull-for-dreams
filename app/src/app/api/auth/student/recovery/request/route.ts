import { z } from "zod";
import { requestRecovery } from "@/lib/contact";
import { getPool } from "@/lib/db";
import { parseEnv } from "@/lib/env";
import { json, requestCtx, sameOrigin } from "@/lib/http";
import { StudentAuthError } from "@/lib/otp";

const body = z.object({ studentId: z.string().min(1).max(40), name: z.string().min(1).max(120), newEmail: z.string().min(3).max(200) });

// Public. Always answers the same, so it cannot be used to find out who is a student.
export async function POST(req: Request) {
  if (!sameOrigin(req, parseEnv().PUBLIC_BASE_URL)) return json({ error: "forbidden" }, 403);
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    await requestRecovery(getPool(), parsed.data, requestCtx(req));
    return json({ ok: true, message: "If the details match, an admin will contact you to check your identity." });
  } catch (e) {
    if (e instanceof StudentAuthError) return json({ error: e.code }, 400);
    throw e;
  }
}
