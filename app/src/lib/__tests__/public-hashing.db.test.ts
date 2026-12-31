import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as resetRoute } from "@/app/api/auth/student/forgot/reset/route";
import { POST as acceptRoute } from "@/app/api/auth/staff/invite/accept/route";
import { POST as confirmRoute } from "@/app/api/auth/staff/invite/confirm/route";
import { RATE } from "../limits";
import { hashPassword } from "../password";
import { acceptInvite, createStaffInvite } from "../staff-auth";
import { forgotReset, forgotStart } from "../student-auth";
import { PASSWORD, hasDb, k, testPool } from "./helpers";
import { Capture, ip, makeStudent } from "./students-helper";

vi.mock("../password", async (original) => {
  const real = await original<typeof import("../password")>();
  return { ...real, hashPassword: vi.fn(real.hashPassword) };
});
const hashed = vi.mocked(hashPassword);

/** Hashing a password is slow on purpose. Nobody may make the server do it with made-up details (#166). */
describe.skipIf(!hasDb)("public requests that hash a password", () => {
  const db = testPool();
  afterAll(() => db.end());
  beforeEach(() => { hashed.mockClear(); });

  it("password reset: not for an unknown student or a wrong code, and a weak password leaves the code usable", async () => {
    const { id } = await makeStudent(db);
    const d = new Capture(), t = new Date();
    await forgotStart(db, { studentId: id }, { ip: ip() }, t, { delivery: d }, k);
    const code = d.code("email");
    const reset = (studentId: string, c: string, newPassword = "a brand new passphrase") => forgotReset(db, { studentId, code: c, newPassword }, { ip: ip() }, t, k);
    hashed.mockClear();
    expect(await reset("NOBODY-HERE", code)).toBe(false);
    expect(await reset(id, code === "000000" ? "111111" : "000000")).toBe(false);
    await expect(reset(id, code, "short")).rejects.toMatchObject({ code: "invalid_input" });
    expect(hashed).not.toHaveBeenCalled();
    expect(await reset(id, code)).toBe(true);
    expect(hashed).toHaveBeenCalledTimes(1);
  });

  it("staff invite: not for a made-up link", async () => {
    await expect(acceptInvite(db, { token: "not-a-real-token-at-all", password: PASSWORD }, {}, new Date(), k)).rejects.toMatchObject({ code: "invalid_invite" });
    expect(hashed).not.toHaveBeenCalled();
    const inv = await createStaffInvite(db, { invitedBy: null, name: "H", email: `hash${Date.now()}@example.org`, roles: ["admin"] }, {}, new Date(), k);
    await acceptInvite(db, { token: inv.token, password: PASSWORD }, {}, new Date(), k);
    expect(hashed).toHaveBeenCalledTimes(1);
  });

  const own = process.env.PUBLIC_BASE_URL ?? "http://localhost:3000";
  const post = (route: (r: Request) => Promise<Response>, from: string, body: unknown) =>
    route(new Request(`${own}/x`, { method: "POST", headers: { origin: own, "content-type": "application/json", "x-forwarded-for": from }, body: JSON.stringify(body) }));

  it.each([
    ["password reset", [resetRoute], RATE.resetPerIp.limit, { studentId: "NOBODY-HERE", code: "000000", newPassword: PASSWORD }],
    ["invite setup (both steps together)", [acceptRoute, confirmRoute], RATE.inviteSetupPerIp.limit, { token: "not-a-real-token-at-all", password: PASSWORD, code: "000000" }],
  ])("%s: too many tries from one address answer 429, other addresses are not affected", async (_name, routes, limit, body) => {
    const from = ip();
    for (let i = 0; i < limit; i++) expect((await post(routes[i % routes.length]!, from, body)).status).toBe(400);
    for (const route of routes) {
      const r = await post(route, from, body);
      expect(r.status).toBe(429);
      expect(await r.json()).toMatchObject({ error: "rate_limited" });
      expect((await post(route, ip(), body)).status).toBe(400);
    }
    expect(hashed).not.toHaveBeenCalled();
  });
});
