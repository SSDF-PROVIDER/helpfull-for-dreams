import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setAgreementCheck, setPrincipalResolver, withPermission, withSession } from "../authz";
import type { Role } from "../permissions";

const req = new Request("http://localhost/x");
const ok = () => Response.json({ ok: true });

// Without a database: approvers count as having accepted the agreement unless a test says otherwise.
beforeEach(() => setAgreementCheck(async () => true));
afterEach(() => { setPrincipalResolver(async () => null); setAgreementCheck(null); });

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

describe("an approver opens nothing before accepting the confidentiality agreement (#47)", () => {
  const asked: string[] = [];
  const handler = vi.fn(() => Response.json({ ok: true }));
  const as = (roles: Role[]) => setPrincipalResolver(async () => ({ personId: "p9", roles }));
  beforeEach(() => { asked.length = 0; handler.mockClear(); setAgreementCheck(async (id) => { asked.push(id); return false; }); });

  it("refuses an approver who has not accepted, with a clear answer, and never runs the handler", async () => {
    as(["approver"]);
    const res = await withPermission("claim.decide", handler)(req, {});
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: "agreement_required" });
    expect(handler).not.toHaveBeenCalled();
    expect(asked).toEqual(["p9"]);
  });
  it("covers every approver action, not only deciding", async () => {
    as(["approver"]);
    for (const a of ["bill.verify", "student.view_identity", "student.view_bank_last4", "audit.view"] as const) expect((await withPermission(a, handler)(req, {})).status, a).toBe(403);
    expect(handler).not.toHaveBeenCalled();
  });
  it("lets an approver who has accepted through", async () => {
    setAgreementCheck(async () => true);
    as(["approver"]);
    expect((await withPermission("claim.decide", handler)(req, {})).status).toBe(200);
    expect(handler).toHaveBeenCalledTimes(1);
  });
  it("does not ask, and does not block, anyone who does not hold the approver role", async () => {
    for (const roles of [["sponsor"], ["owner"], ["admin"]] as Role[][]) {
      as(roles);
      expect((await withPermission("claim.decide", handler)(req, {})).status === 200, roles.join()).toBe(roles.includes("sponsor"));
    }
    expect(asked).toEqual([]);
  });
  it("a sponsor who is also an approver waits only where the approver role gives them more: deciding alone, not the work both roles do", async () => {
    as(["approver", "sponsor"]);
    expect((await withPermission("claim.decide", handler)(req, {})).status).toBe(403); // the approver role lets them decide without a second person
    expect((await withPermission("bill.verify", handler)(req, {})).status).toBe(200);
    expect((await withPermission("audit.view", handler)(req, {})).status).toBe(200);
    expect(asked).toEqual(["p9"]); // asked once, for the first only
  });
  it("a role that is refused anyway is refused as before (no agreement question for a student)", async () => {
    as(["student"]);
    expect((await withPermission("claim.decide", handler)(req, {})).status).toBe(403);
    expect(asked).toEqual([]);
  });
  it("is checked before a fresh authenticator code is asked for", async () => {
    as(["approver"]);
    const res = await withPermission("claim.decide", handler, { stepUp: true })(req, {});
    expect(await res.json()).toMatchObject({ error: "agreement_required" });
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
