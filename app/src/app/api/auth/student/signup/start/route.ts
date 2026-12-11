import { z } from "zod";
import { getPool } from "@/lib/db";
import { parseEnv } from "@/lib/env";
import { json, requestCtx, sameOrigin } from "@/lib/http";
import { StudentAuthError, signupStart } from "@/lib/student-auth";

const body = z.object({
  studentId: z.string().min(1).max(40), name: z.string().min(1).max(120), passingYear: z.number().int(),
  secondSecret: z.string().min(1).max(40), mobile: z.string().min(5).max(20), email: z.string().max(200).default(""), password: z.string().max(200),
});

// Public by necessity: the roll-list match, OTP and rate limits are the protection.
export async function POST(req: Request) {
  if (!sameOrigin(req, parseEnv().PUBLIC_BASE_URL)) return json({ error: "forbidden" }, 403);
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    return json(await signupStart(getPool(), parsed.data, requestCtx(req)));
  } catch (e) {
    if (e instanceof StudentAuthError) return json({ error: e.code, details: e.details }, e.code === "delivery_failed" ? 503 : 400);
    throw e;
  }
}
