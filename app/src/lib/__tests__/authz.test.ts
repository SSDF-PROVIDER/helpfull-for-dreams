import { afterEach, describe, expect, it } from "vitest";
import { setPrincipalResolver, withPermission } from "../authz";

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
