import { AUTH } from "./auth-config";

export const json = (body: unknown, status = 200, headers: HeadersInit = {}) => Response.json(body, { status, headers });

/** The cookie's value, or null when it is missing or not validly encoded. */
export function readCookie(req: Request, name: string): string | null {
  const header = req.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k !== name) continue;
    try { return decodeURIComponent(v.join("=")); } catch { return null; }
  }
  return null;
}

export const sessionCookie = (token: string, secure: boolean): string =>
  `${AUTH.cookieName}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`;
export const clearSessionCookie = (secure: boolean): string =>
  `${AUTH.cookieName}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? "; Secure" : ""}`;

/** First address in X-Forwarded-For (set by the proxy in front of the app), else unknown. */
export function clientIp(req: Request): string {
  return req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
}

export const requestCtx = (req: Request) => ({
  ip: clientIp(req),
  device: req.headers.get("user-agent")?.slice(0, 200) ?? null,
  requestId: req.headers.get("x-request-id") ?? null,
});

/** Blocks cross-site form posts: if an Origin header is sent it must match the app's own address. "null" and anything that is not an address are refused. */
export function sameOrigin(req: Request, baseUrl: string): boolean {
  const origin = req.headers.get("origin");
  return origin === null || (URL.canParse(origin) && new URL(origin).origin === new URL(baseUrl).origin);
}

/** A file to download: never cached, never sniffed as another type. */
export const attachment = (body: BodyInit, contentType: string, filename: string): Response =>
  new Response(body, { headers: { "Content-Type": contentType, "Content-Disposition": `attachment; filename="${filename}"`, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
