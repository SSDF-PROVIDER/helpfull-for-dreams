import { randomUUID } from "node:crypto";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { POST } from "@/app/api/sponsor/categories/propose/route";
import { setPrincipalResolver } from "../authz";
import { approveCategoryChange, listCategories } from "../categories";
import type { CategoryVersion } from "../categories";
import { rupees } from "../money";
import { hasDb, k, testPool } from "./helpers";
import { makeStaff } from "./students-helper";

/** The route is what the sponsor's form really calls: rupees and tick boxes in, paise and claim types stored. */
describe.skipIf(!hasDb)("POST /api/sponsor/categories/propose", () => {
  const db = testPool();
  afterAll(() => db.end());
  afterEach(() => setPrincipalResolver(async () => null));

  const own = process.env.PUBLIC_BASE_URL ?? "http://localhost:3000";
  const call = (body: unknown, headers: Record<string, string> = {}) =>
    POST(new Request(`${own}/api/sponsor/categories/propose`, { method: "POST", headers: { "content-type": "application/json", origin: own, ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) }), {});
  /** Signs in as a person with a fresh authenticator check. */
  async function signedInAs(...roles: ("sponsor" | "owner" | "admin")[]) {
    const personId = await makeStaff(db, ...roles);
    setPrincipalResolver(async () => ({ personId, roles, stepUpAt: new Date() }));
    return personId;
  }
  const form = (over: Record<string, unknown> = {}) => ({
    op: "create", name: `Route ${randomUUID().slice(0, 8)}`, group: "Education", description: "", supportPeriod: "per_year",
    min: 500, typical: 1500.5, max: 3000, allowAdvance: true, allowStaged: false, health: false, emergency: false, reason: "survey", ...over,
  });
  const approve = async (id: string) => approveCategoryChange(db, { id, approvedBy: await makeStaff(db, "sponsor") }, new Date(), k);
  const find = async (name: string): Promise<CategoryVersion | undefined> => (await listCategories(db, { includeRetired: true })).find((c) => c.name === name);

  it("turns rupees into paise and tick boxes into claim types, and a second sponsor's approval makes it real", async () => {
    await signedInAs("sponsor");
    const body = form();
    const res = await call(body);
    expect(res.status).toBe(200);
    await approve((await res.json()).id);
    expect(await find(body.name as string)).toMatchObject({ minPaise: rupees(500), typicalPaise: 150050, maxPaise: rupees(3000), claimTypes: ["reimbursement", "advance"] });
  });
  it("a description that was filled in can be cleared through the route", async () => {
    await signedInAs("sponsor");
    const body = form({ description: "Textbooks and notes" });
    const created = await approve((await (await call(body)).json()).id);
    const res = await call({ op: "edit", categoryId: created.categoryId, description: "", reason: "not needed" });
    expect(res.status).toBe(200);
    await approve((await res.json()).id);
    expect(await find(body.name as string)).toMatchObject({ description: "", version: 2 });
  });
  it("both extra claim types, and the flags", async () => {
    await signedInAs("sponsor");
    const body = form({ allowAdvance: true, allowStaged: true, health: true });
    await approve((await (await call(body)).json()).id);
    expect(await find(body.name as string)).toMatchObject({ claimTypes: ["reimbursement", "advance", "staged"], health: true, emergency: false });
  });
  it("an amount with more than two decimals, or a negative one, is refused and says which field", async () => {
    await signedInAs("sponsor");
    const res = await call(form({ min: 12.345, max: -5 }));
    expect(res.status).toBe(400);
    expect((await res.json()).problems).toEqual(["Min, Max: enter an amount in rupees, at most two decimals"]);
  });
  it("the rules are explained in words: amounts out of order", async () => {
    await signedInAs("sponsor");
    const res = await call(form({ min: 5000, typical: 100, max: 200 }));
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: "invalid", problems: expect.arrayContaining([expect.stringContaining("go up in that order")]) });
  });
  it("a name that exists is a 409 (conflict)", async () => {
    await signedInAs("sponsor");
    const body = form();
    await approve((await (await call(body)).json()).id);
    const res = await call(form({ name: (body.name as string).toLowerCase() }));
    expect(res.status).toBe(409);
    expect((await res.json()).error).toBe("name_taken");
  });
  it("a category that does not exist is a 404, and a missing reason is a 400", async () => {
    await signedInAs("sponsor");
    expect((await call({ op: "retire", categoryId: randomUUID(), reason: "x" })).status).toBe(404);
    const noReason = await call(form({ reason: "  " }));
    expect(noReason.status).toBe(400);
    expect((await noReason.json()).error).toBe("reason_required");
  });
  it("only sponsors may use it, and only with a fresh authenticator check, and not from another website", async () => {
    await signedInAs("owner");
    expect((await call(form())).status).toBe(403);
    await signedInAs("admin");
    expect((await call(form())).status).toBe(403);
    const personId = await makeStaff(db, "sponsor");
    setPrincipalResolver(async () => ({ personId, roles: ["sponsor"], stepUpAt: new Date(Date.now() - 60 * 60_000) }));
    const stale = await call(form());
    expect(stale.status).toBe(403);
    expect((await stale.json()).error).toBe("step_up_required");
    await signedInAs("sponsor");
    expect((await call(form(), { origin: "https://evil.example" })).status).toBe(403);
    setPrincipalResolver(async () => null);
    expect((await call(form())).status).toBe(401);
  });
  it("garbage in is a 400, not a crash", async () => {
    await signedInAs("sponsor");
    for (const bad of ["not json", "{}", JSON.stringify({ op: "delete", reason: "x" }), JSON.stringify(form({ supportPeriod: "weekly" })), JSON.stringify(form({ min: "500" }))]) {
      expect((await call(bad)).status, bad).toBe(400);
    }
  });
});
