import { beforeEach, describe, expect, it, vi } from "vitest";

// Server pages cannot run here, so the things they read are replaced: the session, the agreement, and the redirect.
const state = vi.hoisted(() => ({ principal: null as null | { personId: string; roles: string[] }, accepted: true, asked: 0 }));
vi.mock("next/headers", () => ({ cookies: async () => ({ get: () => ({ value: "token" }) }) }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => { throw new Error(`redirect:${to}`); },
  notFound: () => { throw new Error("notFound"); },
}));
vi.mock("../db", () => ({ getPool: () => ({}) }));
vi.mock("../sessions", () => ({ resolveSession: async () => (state.principal ? { ...state.principal, sessionId: "s", stepUpAt: null } : null) }));
vi.mock("../confidentiality", () => ({ hasAcceptedConfidentiality: async () => { state.asked++; return state.accepted; } }));

const { requireStaff } = await import("../page-auth");
const go = (opts?: Parameters<typeof requireStaff>[0]) => requireStaff(opts).then(() => "ok", (e: Error) => e.message);

describe("staff pages and the confidentiality agreement (#47)", () => {
  beforeEach(() => { state.principal = { personId: "p1", roles: ["approver"] }; state.accepted = true; state.asked = 0; });

  it("an approver who has not accepted is sent to the agreement from any staff page", async () => {
    state.accepted = false;
    expect(await go()).toBe("redirect:/staff/approver/agreement");
    expect(await go({ roles: ["approver"] })).toBe("redirect:/staff/approver/agreement");
  });
  it("the agreement page itself is reachable (otherwise they could never accept)", async () => {
    state.accepted = false;
    expect(await go({ roles: ["approver"], beforeAgreement: true })).toBe("ok");
  });
  it("an approver who has accepted goes in", async () => {
    expect(await go()).toBe("ok");
  });
  it("anyone who holds the approver role is sent there, whatever else they hold (and once they accept their other pages open)", async () => {
    state.accepted = false;
    for (const roles of [["approver", "sponsor"], ["approver", "admin"], ["approver", "owner"]]) {
      state.principal = { personId: "p1", roles };
      expect(await go(), roles.join()).toBe("redirect:/staff/approver/agreement");
      state.accepted = true;
      expect(await go(), `${roles.join()} accepted`).toBe("ok");
      state.accepted = false;
    }
  });
  it("people without the approver role are not sent there, and are not even asked", async () => {
    state.accepted = false; state.asked = 0;
    for (const roles of [["sponsor"], ["owner"], ["admin"], ["owner", "sponsor"]]) {
      state.principal = { personId: "p1", roles };
      expect(await go(), roles.join()).toBe("ok");
    }
    expect(state.asked).toBe(0);
  });
  it("the sign-in and role checks still come first", async () => {
    state.principal = null;
    expect(await go()).toBe("redirect:/staff/login");
    state.principal = { personId: "p1", roles: ["student"] };
    expect(await go()).toBe("redirect:/student");
    state.principal = { personId: "p1", roles: ["approver"] }; state.accepted = false;
    expect(await go({ roles: ["admin"] })).toBe("notFound"); // not told the page exists, and not sent to the agreement either
  });
});
