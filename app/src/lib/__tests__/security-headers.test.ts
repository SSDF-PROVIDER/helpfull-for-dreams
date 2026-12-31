import { describe, expect, it } from "vitest";
import config from "../../../next.config";
import { DOCUMENT_FRAME_HEADERS, DOCUMENT_VIEWER_PATH, SECURITY_HEADERS } from "../security-headers";

describe("security headers", () => {
  it("are applied to every path by the Next config", async () => {
    const rules = await config.headers!();
    expect(rules).toHaveLength(2);
    expect(rules[0]!.source).toBe("/:path*");
    expect(rules[0]!.headers).toEqual([...SECURITY_HEADERS]);
  });
  it("let only our own pages frame a claim document (the watermarked viewer, #52), and nothing else", async () => {
    const rules = await config.headers!();
    expect(rules[1]).toEqual({ source: DOCUMENT_VIEWER_PATH, headers: [...DOCUMENT_FRAME_HEADERS] });
    expect(DOCUMENT_VIEWER_PATH).toBe("/api/approver/claims/:id/documents/:versionId");
    const h = Object.fromEntries(DOCUMENT_FRAME_HEADERS.map((x) => [x.key, x.value]));
    expect(h).toEqual({ "X-Frame-Options": "SAMEORIGIN", "Content-Security-Policy": "frame-ancestors 'self'" });
  });
  it("stop sniffing, framing and referrer leaks, and force HTTPS", () => {
    const h = Object.fromEntries(SECURITY_HEADERS.map((x) => [x.key, x.value]));
    expect(h["X-Content-Type-Options"]).toBe("nosniff");
    expect(h["X-Frame-Options"]).toBe("DENY");
    expect(h["Referrer-Policy"]).toBe("no-referrer");
    expect(h["Strict-Transport-Security"]).toMatch(/max-age=\d{7,}/);
    expect(h["Permissions-Policy"]).toContain("geolocation=()");
    expect(h["Content-Security-Policy"]!.split("; ").sort()).toEqual(["base-uri 'self'", "form-action 'self'", "frame-ancestors 'none'", "object-src 'none'"]);
  });
});
