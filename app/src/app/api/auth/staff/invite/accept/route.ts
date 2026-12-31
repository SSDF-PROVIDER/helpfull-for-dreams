import QRCode from "qrcode";
import { z } from "zod";
import { parseEnv } from "@/lib/env";
import { clientIp, json, requestCtx, sameOrigin } from "@/lib/http";
import { getPool } from "@/lib/db";
import { allowRate } from "@/lib/rate-limit";
import { AuthError, acceptInvite } from "@/lib/staff-auth";

const body = z.object({ token: z.string().min(10), password: z.string() });

// Public: the one-time invite token is the credential.
export async function POST(req: Request) {
  if (!sameOrigin(req, parseEnv().PUBLIC_BASE_URL)) return json({ error: "forbidden" }, 403);
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  if (!(await allowRate(getPool(), "inviteSetupPerIp", clientIp(req)))) return json({ error: "rate_limited" }, 429);
  try {
    const { secret, uri } = await acceptInvite(getPool(), parsed.data, requestCtx(req));
    // a picture of the code to scan with an authenticator app (an inline image, nothing is stored)
    return json({ secret, uri, qr: await QRCode.toDataURL(uri, { margin: 1, width: 220 }) });
  } catch (e) {
    if (e instanceof AuthError) return json({ error: e.code, details: e.details }, e.status);
    throw e;
  }
}
