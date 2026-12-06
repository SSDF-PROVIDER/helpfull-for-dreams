import { afterAll, afterEach, describe, expect, it } from "vitest";
import { GET as auditRoute } from "@/app/api/audit/verify/route";
import { POST as acceptRoute } from "@/app/api/approver/agreement/route";
import { setPrincipalResolver } from "../authz";
import { listApprovers } from "../approvers";
import { CONFIDENTIALITY_KIND, CURRENT_CONFIDENTIALITY, acceptConfidentiality, confidentialityStatus, hasAcceptedConfidentiality } from "../confidentiality";
import { makeApprover } from "./approvers-helper";
import { hasDb, k, testPool } from "./helpers";
import { makeStaff, makeStudent } from "./students-helper";

describe.skipIf(!hasDb)("approver confidentiality agreement (#47)", () => {
  const db = testPool();
  afterAll(() => db.end());
  afterEach(() => setPrincipalResolver(async () => null));

  const accept = (personId: string, o: { roles?: string[]; version?: string; accepted?: boolean; ip?: string | null } = {}, at = new Date()) =>
    acceptConfidentiality(db, { personId, roles: o.roles ?? ["approver"], version: o.version ?? CURRENT_CONFIDENTIALITY, accepted: o.accepted ?? true, ip: o.ip }, at, k);
  const rows = async (personId: string) => (await db.query<{ version: string; accepted_at: Date; ip: string | null }>("SELECT version, accepted_at, ip FROM consents WHERE person_id = $1 AND kind = $2 ORDER BY id", [personId, CONFIDENTIALITY_KIND])).rows;

  it("accepting stores the version, the time and where from; the approver is then ready", async () => {
    const person = await makeApprover(db);
    expect(await hasAcceptedConfidentiality(db, person)).toBe(false);
    const at = new Date("2030-03-04T05:06:07Z");
    expect(await accept(person, { ip: "10.1.2.3" }, at)).toEqual({ version: CURRENT_CONFIDENTIALITY, acceptedAt: at });
    expect(await rows(person)).toEqual([{ version: CURRENT_CONFIDENTIALITY, accepted_at: at, ip: "10.1.2.3" }]);
    expect(await hasAcceptedConfidentiality(db, person)).toBe(true);
    expect(await confidentialityStatus(db, person)).toEqual({ version: CURRENT_CONFIDENTIALITY, acceptedAt: at });
  });
  it("is written in the audit log, naming the version and nothing personal", async () => {
    const person = await makeApprover(db);
    await accept(person);
    const e = (await db.query("SELECT actor_role, action, entity_type, reason FROM audit_events WHERE entity_id = $1 AND action = 'approver.agreement_accepted'", [person])).rows;
    expect(e).toEqual([{ actor_role: "approver", action: "approver.agreement_accepted", entity_type: "person", reason: `version ${CURRENT_CONFIDENTIALITY}` }]);
  });
  it("accepting again keeps the first record (and its time); two clicks at once store it once", async () => {
    const person = await makeApprover(db);
    const first = new Date("2030-01-01T00:00:00Z");
    await accept(person, {}, first);
    expect(await accept(person, {}, new Date("2030-06-01T00:00:00Z"))).toMatchObject({ acceptedAt: first });
    expect(await rows(person)).toHaveLength(1);
    const other = await makeApprover(db);
    await Promise.all(Array.from({ length: 5 }, () => accept(other)));
    expect(await rows(other)).toHaveLength(1);
  });
  it("takes turns on the person: while something else holds their record, accepting waits for it and then stores one record", async () => {
    const person = await makeApprover(db);
    const holder = await db.connect();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT 1 FROM persons WHERE id = $1 FOR SHARE", [person]); // blocks a FOR UPDATE, but not the foreign-key check of an insert
      let done = false;
      const pending = accept(person).then((r) => { done = true; return r; });
      await new Promise((r) => setTimeout(r, 300));
      expect(done, "accepting must wait for the person's record").toBe(false);
      await holder.query("COMMIT");
      await pending;
    } finally {
      holder.release();
    }
    expect(await rows(person)).toHaveLength(1);
  });
  it("is refused for anyone who is not an approver, for an unticked box, and for an older version; nothing is stored", async () => {
    const person = await makeApprover(db), student = (await makeStudent(db)).personId, sponsor = await makeStaff(db, "sponsor");
    await expect(accept(student, { roles: ["student"] })).rejects.toMatchObject({ code: "not_approver", status: 403 });
    await expect(accept(sponsor, { roles: ["sponsor"] })).rejects.toMatchObject({ code: "not_approver", status: 403 });
    await expect(accept(person, { accepted: false })).rejects.toMatchObject({ code: "not_accepted" });
    await expect(accept(person, { version: "2020-1" })).rejects.toMatchObject({ code: "stale_version", status: 409 });
    await expect(accept(person, { version: "" })).rejects.toMatchObject({ code: "stale_version" });
    for (const id of [person, student, sponsor]) expect(await rows(id)).toEqual([]);
  });
  it("a new version asks again: an approver who accepted only an older one is not ready", async () => {
    const person = await makeApprover(db);
    // An explicit earlier time from this machine's clock: the database's own now() can run slightly ahead of it and look newer than the acceptance below.
    await db.query("INSERT INTO consents (person_id, kind, version, accepted_at) VALUES ($1,$2,'2019-1',$3)", [person, CONFIDENTIALITY_KIND, new Date(Date.now() - 86_400_000)]);
    expect(await hasAcceptedConfidentiality(db, person)).toBe(false);
    await accept(person);
    expect(await hasAcceptedConfidentiality(db, person)).toBe(true);
    expect((await rows(person)).map((r) => r.version)).toEqual(["2019-1", CURRENT_CONFIDENTIALITY]); // the old acceptance stays on record
  });
  it("another kind of consent, or someone else's, does not count", async () => {
    const [a, b] = [await makeApprover(db), await makeApprover(db)];
    await db.query("INSERT INTO consents (person_id, kind, version, accepted_at) VALUES ($1,'claim_declaration',$2,now())", [a, CURRENT_CONFIDENTIALITY]);
    await accept(b);
    expect(await hasAcceptedConfidentiality(db, a)).toBe(false);
  });
  it("sponsors see who is ready: when each approver accepted the agreement in force, or null", async () => {
    const [ready, waiting] = [await makeApprover(db), await makeApprover(db)];
    const at = new Date();
    await accept(ready, {}, at);
    const list = await listApprovers(db, at, k);
    expect(list.find((a) => a.personId === ready)!.agreementAcceptedAt).toEqual(at);
    expect(list.find((a) => a.personId === waiting)!.agreementAcceptedAt).toBeNull();
  });

  describe("through the real routes", () => {
    const own = process.env.PUBLIC_BASE_URL ?? "http://localhost:3000";
    const as = (personId: string, roles: string[]) => setPrincipalResolver(async () => ({ personId, roles: roles as never }));
    const post = (body: unknown) => (acceptRoute as never as (r: Request, c: unknown) => Promise<Response>)(
      new Request(`${own}/api/approver/agreement`, { method: "POST", headers: { origin: own, "content-type": "application/json" }, body: typeof body === "string" ? body : JSON.stringify(body) }), {});
    const openAnything = () => (auditRoute as never as (r: Request, c: unknown) => Promise<Response>)(new Request(`${own}/api/audit/verify`), {});

    it("before accepting an approver is refused every approver action; after accepting the same call gets past the gate", async () => {
      const person = await makeApprover(db);
      as(person, ["approver"]);
      const before = await openAnything();
      expect(before.status).toBe(403);
      expect(await before.json()).toMatchObject({ error: "agreement_required" });
      const res = await post({ version: CURRENT_CONFIDENTIALITY, accepted: true });
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ version: CURRENT_CONFIDENTIALITY });
      const after = await openAnything();
      expect(after.status).toBe(403);
      expect(await after.json()).toEqual({ error: "forbidden" }); // the route's own rule (owners and sponsors only): the gate no longer stops them
    });
    it("a sponsor is never held up by it, and a person who is also an approver can do sponsor work", async () => {
      const sponsor = await makeStaff(db, "sponsor");
      as(sponsor, ["sponsor"]);
      expect((await openAnything()).status).toBe(200);
      const both = await makeApprover(db);
      as(both, ["approver", "sponsor"]);
      expect((await openAnything()).status).toBe(200);
    });
    it("answers plainly: 401 when signed out, 400 for a bad body, 400 unticked, 409 old version, 403 for a student", async () => {
      expect((await post({ version: CURRENT_CONFIDENTIALITY, accepted: true })).status).toBe(401);
      const person = await makeApprover(db);
      as(person, ["approver"]);
      expect((await post("not json")).status).toBe(400);
      expect((await post({ version: CURRENT_CONFIDENTIALITY })).status).toBe(400);
      expect((await post({ version: CURRENT_CONFIDENTIALITY, accepted: false })).status).toBe(400);
      expect(await (await post({ version: CURRENT_CONFIDENTIALITY, accepted: false })).json()).toMatchObject({ error: "not_accepted" });
      expect((await post({ version: "2020-1", accepted: true })).status).toBe(409);
      as((await makeStudent(db)).personId, ["student"]);
      const res = await post({ version: CURRENT_CONFIDENTIALITY, accepted: true });
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ error: "not_approver" });
    });
    it("a page from another website cannot accept for them", async () => {
      const person = await makeApprover(db);
      as(person, ["approver"]);
      const res = await (acceptRoute as never as (r: Request, c: unknown) => Promise<Response>)(
        new Request(`${own}/api/approver/agreement`, { method: "POST", headers: { origin: "https://evil.example", "content-type": "application/json" }, body: JSON.stringify({ version: CURRENT_CONFIDENTIALITY, accepted: true }) }), {});
      expect(res.status).toBe(403);
      expect(await rows(person)).toEqual([]);
    });
  });
});
