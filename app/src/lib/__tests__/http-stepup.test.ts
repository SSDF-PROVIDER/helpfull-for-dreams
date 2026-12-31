import { afterEach, describe, expect, it } from "vitest";
import { setPrincipalResolver, withPermission } from "../authz";
import { clientIp, readCookie, sameOrigin, sessionCookie } from "../http";
import { stepUpValid } from "../sessions";

const req = (init: RequestInit = {}) => new Request("http://localhost/x", init);
afterEach(() => setPrincipalResolver(async () => null));

describe("http helpers", () => {
  it("reads cookies", () => {
    expect(readCookie(req({ headers: { cookie: "a=1; ssdf_session=tok%2Fen; b=2" } }), "ssdf_session")).toBe("tok/en");
    expect(readCookie(req(), "ssdf_session")).toBeNull();
    expect(readCookie(req({ headers: { cookie: "ssdf_session=%E0%A4%A" } }), "ssdf_session")).toBeNull(); // not valid encoding
  });
  it("session cookie is HttpOnly and SameSite, Secure in production", () => {
    expect(sessionCookie("t", false)).toMatch(/HttpOnly; SameSite=Lax$/);
    expect(sessionCookie("t", true)).toMatch(/; Secure$/);
  });
  it("rejects cross-site posts but allows same-origin and no Origin", () => {
    const base = "https://ssdf.example.org";
    expect(sameOrigin(req({ headers: { origin: "https://ssdf.example.org" } }), base)).toBe(true);
    expect(sameOrigin(req({ headers: { origin: "https://evil.example" } }), base)).toBe(false);
    expect(sameOrigin(req(), base)).toBe(true);
    for (const origin of ["null", "not-a-url", "http://ssdf.example.org", "https://ssdf.example.org:8443"]) expect(sameOrigin(req({ headers: { origin } }), base), origin).toBe(false);
  });
  it("takes the first forwarded address", () => {
    expect(clientIp(req({ headers: { "x-forwarded-for": "1.2.3.4, 10.0.0.1" } }))).toBe("1.2.3.4");
    expect(clientIp(req())).toBe("unknown");
  });
});

describe("malformed headers", () => {
  it("answer 403 or 401, never a server error", async () => {
    setPrincipalResolver(null); // the real one, which reads the session cookie
    const handler = withPermission("money.record_pay_confirm", () => Response.json({ ok: true }));
    for (const origin of ["null", "not-a-url"]) expect((await handler(req({ method: "POST", headers: { origin } }), {})).status).toBe(403);
    expect((await handler(req({ headers: { cookie: "ssdf_session=%E0%A4%A" } }), {})).status).toBe(401);
  });
});

describe("step-up (10 minutes)", () => {
  const t0 = new Date("2026-01-01T10:00:00Z");
  it("is valid for 10 minutes and not after", () => {
    expect(stepUpValid(t0, new Date(t0.getTime() + 10 * 60_000))).toBe(true);
    expect(stepUpValid(t0, new Date(t0.getTime() + 10 * 60_000 + 1))).toBe(false);
    expect(stepUpValid(null, t0)).toBe(false);
  });
  it("withPermission(stepUp) answers 403 step_up_required when the check is stale", async () => {
    const handler = withPermission("money.record_pay_confirm", () => Response.json({ ok: true }), { stepUp: true });
    setPrincipalResolver(async () => ({ personId: "p", roles: ["sponsor"], stepUpAt: new Date(Date.now() - 11 * 60_000) }));
    const stale = await handler(req(), {});
    expect(stale.status).toBe(403);
    expect(await stale.json()).toEqual({ error: "step_up_required" });
    setPrincipalResolver(async () => ({ personId: "p", roles: ["sponsor"], stepUpAt: new Date() }));
    expect((await handler(req(), {})).status).toBe(200);
    setPrincipalResolver(async () => ({ personId: "p", roles: ["sponsor"], stepUpAt: null }));
    expect((await handler(req(), {})).status).toBe(403);
  });
});
