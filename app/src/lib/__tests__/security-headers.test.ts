import { describe, expect, it } from "vitest";
import config from "../../../next.config";
import { SECURITY_HEADERS } from "../security-headers";

describe("security headers", () => {
  it("are applied to every path by the Next config", async () => {
    const rules = await config.headers!();
    expect(rules).toHaveLength(1);
    expect(rules[0]!.source).toBe("/:path*");
    expect(rules[0]!.headers).toEqual([...SECURITY_HEADERS]);
  });
  it("stop sniffing, framing and referrer leaks, and force HTTPS", () => {
    const h = Object.fromEntries(SECURITY_HEADERS.map((x) => [x.key, x.value]));
    expect(h["X-Content-Type-Options"]).toBe("nosniff");
    expect(h["X-Frame-Options"]).toBe("DENY");
    expect(h["Referrer-Policy"]).toBe("no-referrer");
    expect(h["Strict-Transport-Security"]).toMatch(/max-age=\d{7,}/);
    expect(h["Permissions-Policy"]).toContain("geolocation=()");
  });
});
