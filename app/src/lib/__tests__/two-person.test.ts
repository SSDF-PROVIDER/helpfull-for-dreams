import { afterAll, describe, expect, it } from "vitest";
import { verifyChain } from "../audit";
import { authorize } from "../permissions";
import { KINDS, PENDING_TTL_MS, TwoPersonError, approveAndExecute, assertDistinctPersons, cancelAction, expireStaleActions, needsSecondPerson, pendingFor, rejectAction, requestAction } from "../two-person";
import type { Kind } from "../two-person";
import { hasDb, testKeys, testPool } from "./helpers";
import { hours, makeStaff } from "./students-helper";

describe("two-person kinds match the permission matrix", () => {
  const kinds = Object.keys(KINDS) as Kind[];
  it.each(kinds)("%s", (kind) => {
    const def = KINDS[kind];
    for (const role of [...def.initiators, ...def.approvers]) {
      expect(authorize([role], def.matrix), `${role} for ${def.matrix}`).toMatchObject({ allowed: true });
    }
    expect(authorize(def.initiators, def.matrix)).toMatchObject({ twoPerson: true });
  });
  it("covers every case in the plan's two-person list", () => {
    for (const k of ["staff.create_sponsor", "approver.create", "approver.raise_limit", "rules.change", "writeoff", "refund", "payments.resume", "reconciliation.signoff"] as Kind[]) {
      expect(KINDS[k]).toBeDefined();
    }
  });
  it("assertDistinctPersons refuses the same person", () => {
    expect(() => assertDistinctPersons("p1", "p1")).toThrow(TwoPersonError);
    expect(() => assertDistinctPersons("p1", "p2")).not.toThrow();
  });
  it("refunds need a second person only above the threshold", () => {
    expect(needsSecondPerson(500_000, 500_000)).toBe(false);
    expect(needsSecondPerson(500_001, 500_000)).toBe(true);
  });
});

describe.skipIf(!hasDb)("two-person actions (#23)", () => {
  const db = testPool();
  afterAll(() => db.end());
  const k = testKeys;
  const ask = (by: string, kind: Kind = "rules.change", now = new Date()) => requestAction(db, { kind, initiatedBy: by, payload: { x: 1 }, reason: "test" }, now, k);
  const ok = async () => "done";

  it("a second, different person approves and the action runs once", async () => {
    const [a, b] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")];
    const id = await ask(a);
    let ran = 0;
    const result = await approveAndExecute(db, { id, approvedBy: b }, async (_d, action) => { ran++; return action.payload; }, new Date(), k);
    expect(result).toEqual({ x: 1 });
    expect(ran).toBe(1);
    await expect(approveAndExecute(db, { id, approvedBy: b }, ok, new Date(), k)).rejects.toMatchObject({ code: "not_pending" });
    expect(ran).toBe(1);
  });

  it("the person who asked cannot approve their own request", async () => {
    const a = await makeStaff(db, "sponsor");
    await expect(approveAndExecute(db, { id: await ask(a), approvedBy: a }, ok, new Date(), k)).rejects.toMatchObject({ code: "same_person" });
  });

  it("one person with two roles or two accounts still counts as one person", async () => {
    const both = await makeStaff(db, "owner", "sponsor"); // two staff roles (two accounts) on one person
    const other = await makeStaff(db, "sponsor");
    const id = await ask(both, "rules.change"); // asks as sponsor
    await expect(approveAndExecute(db, { id, approvedBy: both }, ok, new Date(), k)).rejects.toMatchObject({ code: "same_person" });
    await expect(approveAndExecute(db, { id: await ask(both, "rules.change"), approvedBy: both }, ok, new Date(), k)).rejects.toMatchObject({ code: "same_person" });
    // creating a sponsor needs two OWNERS: a second role on the same person does not help
    await makeStaff(db, "owner"); // another owner exists, so one-owner mode (see one-owner-mode.db.test.ts) does not apply
    const idSponsor = await ask(both, "staff.create_sponsor");
    await expect(approveAndExecute(db, { id: idSponsor, approvedBy: both }, ok, new Date(), k)).rejects.toMatchObject({ code: "same_person" });
    await expect(approveAndExecute(db, { id: idSponsor, approvedBy: other }, ok, new Date(), k)).rejects.toMatchObject({ code: "not_authorized_to_approve" }); // a sponsor is not an owner
    const owner2 = await makeStaff(db, "owner");
    await expect(approveAndExecute(db, { id: idSponsor, approvedBy: owner2 }, ok, new Date(), k)).resolves.toBe("done");
  });

  it("the database refuses an approval by the person who asked, even if the code is bypassed", async () => {
    const a = await makeStaff(db, "sponsor");
    const id = await ask(a);
    await expect(db.query("UPDATE two_person_actions SET status = 'executed', decided_by = initiated_by WHERE id = $1", [id])).rejects.toThrow(/second, different person/);
  });

  it("only the right roles can ask and approve", async () => {
    const approver = await makeStaff(db, "approver"), sponsor = await makeStaff(db, "sponsor"), sponsor2 = await makeStaff(db, "sponsor");
    await expect(ask(approver, "rules.change")).rejects.toMatchObject({ code: "not_authorized_to_initiate" });
    await expect(ask(sponsor, "staff.create_sponsor")).rejects.toMatchObject({ code: "not_authorized_to_initiate" });
    const id = await ask(sponsor);
    await expect(approveAndExecute(db, { id, approvedBy: approver }, ok, new Date(), k)).rejects.toMatchObject({ code: "not_authorized_to_approve" });
    await expect(approveAndExecute(db, { id, approvedBy: sponsor2 }, ok, new Date(), k)).resolves.toBe("done");
  });

  it("a deactivated person cannot approve", async () => {
    const [a, b] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")];
    const id = await ask(a);
    await db.query("UPDATE users SET status = 'deactivated' WHERE person_id = $1", [b]);
    await expect(approveAndExecute(db, { id, approvedBy: b }, ok, new Date(), k)).rejects.toMatchObject({ code: "not_authorized_to_approve" });
  });

  it("requests expire after 7 days", async () => {
    const [a, b] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")];
    const t0 = new Date();
    const id = await ask(a, "rules.change", t0);
    const late = new Date(t0.getTime() + PENDING_TTL_MS + 1000);
    await expect(approveAndExecute(db, { id, approvedBy: b }, ok, late, k)).rejects.toMatchObject({ code: "expired" });
    expect((await pendingFor(db, b, late)).some((x) => x.id === id)).toBe(false); // no longer offered to anyone
    expect(await expireStaleActions(db, late)).toBeGreaterThanOrEqual(1); // the sweep marks it
    expect((await db.query("SELECT status FROM two_person_actions WHERE id = $1", [id])).rows[0].status).toBe("expired");
  });

  it("if the action itself fails, nothing is approved and it can be tried again", async () => {
    const [a, b] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")];
    const id = await ask(a);
    await expect(approveAndExecute(db, { id, approvedBy: b }, async () => { throw new Error("boom"); }, new Date(), k)).rejects.toThrow("boom");
    expect((await db.query("SELECT status FROM two_person_actions WHERE id = $1", [id])).rows[0].status).toBe("pending");
    await expect(approveAndExecute(db, { id, approvedBy: b }, ok, new Date(), k)).resolves.toBe("done");
  });

  it("can be rejected by a second person or cancelled by the person who asked", async () => {
    const [a, b] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")];
    const r = await ask(a);
    await expect(rejectAction(db, { id: r, rejectedBy: a }, new Date(), k)).rejects.toMatchObject({ code: "same_person" });
    await rejectAction(db, { id: r, rejectedBy: b, reason: "not now" }, new Date(), k);
    await expect(approveAndExecute(db, { id: r, approvedBy: b }, ok, new Date(), k)).rejects.toMatchObject({ code: "not_pending" });
    const c = await ask(a);
    await expect(cancelAction(db, { id: c, cancelledBy: b }, new Date(), k)).rejects.toMatchObject({ code: "not_authorized_to_initiate" });
    await cancelAction(db, { id: c, cancelledBy: a }, new Date(), k);
    await expect(approveAndExecute(db, { id: c, approvedBy: b }, ok, new Date(), k)).rejects.toMatchObject({ code: "not_pending" });
  });

  it("people see requests waiting for them, never their own", async () => {
    const [a, b] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")];
    const id = await ask(a);
    expect((await pendingFor(db, b)).some((x) => x.id === id)).toBe(true);
    expect((await pendingFor(db, a)).some((x) => x.id === id)).toBe(false);
    expect((await pendingFor(db, await makeStaff(db, "admin"))).some((x) => x.id === id)).toBe(false);
  });

  it("is audited and the chain stays valid", async () => {
    const [a, b] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")];
    const id = await ask(a);
    await approveAndExecute(db, { id, approvedBy: b }, ok, new Date(), k);
    const actions = (await db.query<{ action: string }>("SELECT action FROM audit_events WHERE entity_id = $1", [id])).rows.map((r) => r.action);
    expect(actions).toEqual(expect.arrayContaining(["twoperson.requested", "twoperson.approved"]));
    expect(await verifyChain(db)).toMatchObject({ ok: true });
    expect(hours(new Date(), 1)).toBeInstanceOf(Date);
  });
});
