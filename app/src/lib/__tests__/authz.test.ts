import { afterEach, describe, expect, it } from "vitest";
import { setPrincipalResolver, withPermission, withSession } from "../authz";

const req = new Request("http://localhost/x");
const ok = () => Response.json({ ok: true });

afterEach(() => setPrincipalResolver(async () => null));

describe("withPermission", () => {
  it("answers 401 when nobody is signed in", async () => {
    const res = await withPermission("claim.decide", ok)(req, {});
    expect(res.status).toBe(401);
  });
  it("answers 403 when the role is not allowed", async () => {
    setPrincipalResolver(async () => ({ personId: "p1", roles: ["student"] }));
    expect((await withPermission("claim.decide", ok)(req, {})).status).toBe(403);
  });
  it("runs the handler when the role is allowed", async () => {
    setPrincipalResolver(async () => ({ personId: "p1", roles: ["approver"] }));
    expect((await withPermission("claim.decide", ok)(req, {})).status).toBe(200);
  });
});

describe("changes sent from another website are refused", () => {
  const post = (origin?: string) => new Request("http://localhost/x", { method: "POST", headers: origin ? { origin } : {} });
  const signedIn = () => setPrincipalResolver(async () => ({ personId: "p1", roles: ["approver"] }));
  const own = process.env.PUBLIC_BASE_URL ?? "http://localhost";

  it("a POST from a different origin is refused before anything else, even when signed in", async () => {
    signedIn();
    expect((await withPermission("claim.decide", ok)(post("https://evil.example"), {})).status).toBe(403);
    expect((await withSession(ok)(post("https://evil.example"), {})).status).toBe(403);
  });
  it("a POST from our own address, or with no Origin header (non-browser clients), goes through", async () => {
    signedIn();
    expect((await withPermission("claim.decide", ok)(post(own), {})).status).toBe(200);
    expect((await withPermission("claim.decide", ok)(post(), {})).status).toBe(200);
  });
  it("reading is not blocked by origin", async () => {
    signedIn();
    const get = new Request("http://localhost/x", { headers: { origin: "https://evil.example" } });
    expect((await withSession(ok)(get, {})).status).toBe(200);
  });
});
