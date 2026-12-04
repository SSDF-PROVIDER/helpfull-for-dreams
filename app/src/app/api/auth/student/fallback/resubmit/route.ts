import { getPool } from "@/lib/db";
import { parseEnv } from "@/lib/env";
import { fallbackResubmit } from "@/lib/fallback";
import { readFallbackForm } from "@/lib/fallback-form";
import { json, requestCtx, sameOrigin } from "@/lib/http";
import { StudentAuthError } from "@/lib/otp";

// Public: the application token is the credential. At most 3 resubmissions, then "contact the fund".
export async function POST(req: Request) {
  if (!sameOrigin(req, parseEnv().PUBLIC_BASE_URL)) return json({ error: "forbidden" }, 403);
  const form = await readFallbackForm(req, ["applicationToken"]);
  if (!form) return json({ error: "invalid" }, 400);
  try {
    const r = await fallbackResubmit(getPool(), { ...form.fields, applicationToken: form.extra.applicationToken!, file: form.file }, requestCtx(req));
    return json(r, r.status === "limit_reached" ? 403 : 200);
  } catch (e) {
    if (e instanceof StudentAuthError) return json({ error: e.code, details: e.details }, 400);
    throw e;
  }
}
