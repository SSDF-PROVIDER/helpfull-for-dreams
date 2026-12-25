import { getPool } from "@/lib/db";
import { parseEnv } from "@/lib/env";
import { cardSignupStart } from "@/lib/card-signup";
import { json, requestCtx, sameOrigin } from "@/lib/http";
import { StudentAuthError } from "@/lib/otp";
import { readFallbackForm } from "@/lib/fallback-form";

/** Which rule refused a sign-up, so that a student who asks can be helped. Only the rule: never what was typed. */
const refused = (reasons: string[]): void => console.info(JSON.stringify({ msg: "signup refused", reasons }));

// Public by necessity: this is how a student signs up. Protected by reading the ID card, the code sent by email, rate limits and file checks. Multipart form: fields plus "file" (the front of the card) and "back".
export async function POST(req: Request) {
  if (!sameOrigin(req, parseEnv().PUBLIC_BASE_URL)) return json({ error: "forbidden" }, 403);
  const form = await readFallbackForm(req, ["studentId"]);
  if (!form?.back) { refused(["form incomplete"]); return json({ error: "invalid" }, 400); }
  try {
    return json(await cardSignupStart(getPool(), { ...form.fields, studentId: form.extra.studentId!, file: form.file, back: form.back, yearConfirmed: form.yearConfirmed }, requestCtx(req)));
  } catch (e) {
    if (e instanceof StudentAuthError) {
      refused([e.code, ...(e.details ?? [])]);
      return json({ error: e.code, details: e.details }, e.code === "delivery_failed" ? 503 : 400);
    }
    throw e;
  }
}
