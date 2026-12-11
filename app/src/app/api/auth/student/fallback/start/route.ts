import { getPool } from "@/lib/db";
import { parseEnv } from "@/lib/env";
import { fallbackStart } from "@/lib/fallback";
import { json, requestCtx, sameOrigin } from "@/lib/http";
import { StudentAuthError } from "@/lib/otp";
import { readFallbackForm } from "@/lib/fallback-form";

// Public by necessity: it is for students who do not match the roll list. Protected by the code sent by email,
// the admin review, rate limits and file checks. Multipart form: fields plus a "file".
export async function POST(req: Request) {
  if (!sameOrigin(req, parseEnv().PUBLIC_BASE_URL)) return json({ error: "forbidden" }, 403);
  const form = await readFallbackForm(req, ["studentId"]);
  if (!form) return json({ error: "invalid" }, 400);
  try {
    return json(await fallbackStart(getPool(), { ...form.fields, studentId: form.extra.studentId!, file: form.file }, requestCtx(req)));
  } catch (e) {
    if (e instanceof StudentAuthError) return json({ error: e.code, details: e.details }, e.code === "delivery_failed" ? 503 : 400);
    throw e;
  }
}
