import { getPool } from "@/lib/db";
import { fallbackStatus } from "@/lib/fallback";
import { json } from "@/lib/http";

// Public: the application token (from the first step) is the credential. The student sees why a
// proof was rejected and how many resubmissions are left.
export async function POST(req: Request) {
  const body = (await req.json().catch(() => null)) as { applicationToken?: string } | null;
  if (!body?.applicationToken) return json({ error: "invalid" }, 400);
  const s = await fallbackStatus(getPool(), { applicationToken: body.applicationToken });
  return s ? json(s) : json({ error: "unknown" }, 404);
}
