import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { verifyChain } from "../audit";
import { confirmDonation, listDonations, recordDonation } from "../donations";
import type { RecordInput } from "../donations";
import { KINDS, approveAndExecute, pendingFor, rejectAction, requestAction, soleHolder } from "../two-person";
import type { Kind } from "../two-person";
import { hasDb, k, testPool } from "./helpers";
import { makeStaff } from "./students-helper";

let n = 0;
const utr = () => `SOLO${Date.now().toString(36).toUpperCase()}${n++}`;
const NOW = new Date("2026-12-26T06:00:00Z");
const donation = (recordedBy: string): RecordInput => ({
  recordedBy, donor: { name: "Founder Gift", pan: null, email: "founder@example.org" }, amountPaise: 10_000_00, mode: "neft", bankReference: utr(), receivedOn: "2026-12-25",
});

describe.skipIf(!hasDb)("one-owner mode (requirements v1.1)", () => {
  const db = testPool();
  let founder = "";
  let suspended: string[] = [];
  const ok = async () => "done";
  const ask = (kind: Kind = "rules.change") => requestAction(db, { kind, initiatedBy: founder, payload: { x: 1 }, reason: "test" }, NOW, k);
  const audits = async (action: string) => Number((await db.query("SELECT count(*) AS n FROM audit_events WHERE action = $1 AND actor_person_id = $2", [action, founder])).rows[0].n);

  beforeAll(async () => {
    founder = await makeStaff(db, "owner", "sponsor");
    // Test files run one at a time: for this file the founder is the only owner and sponsor. Restored afterwards.
    suspended = (await db.query<{ id: string }>(
      "UPDATE users SET status = 'suspended' WHERE role IN ('owner', 'sponsor') AND status = 'active' AND person_id <> $1 RETURNING id", [founder],
    )).rows.map((r) => r.id);
  });
  afterAll(async () => {
    await db.query("UPDATE users SET status = 'active' WHERE id = ANY ($1::uuid[])", [suspended]);
    await db.end();
  });

  it("the database's list of approver roles matches KINDS", async () => {
    for (const kind of Object.keys(KINDS) as Kind[]) {
      const { rows } = await db.query<{ r: string[] }>("SELECT two_person_approver_roles($1)::text[] AS r", [kind]);
      expect(rows[0]!.r.sort(), kind).toEqual([...KINDS[kind].approvers].sort());
    }
    expect((await db.query("SELECT two_person_approver_roles('nonsense')::text[] AS r")).rows[0].r).toEqual([]);
  });

  it("the only owner and sponsor approves their own requests, recorded as done alone", async () => {
    expect(await soleHolder(db, founder, ["sponsor"])).toBe(true);
    expect(await soleHolder(db, founder, ["owner"])).toBe(true);
    const before = await audits("twoperson.approved_alone");
    const rules = await ask("rules.change");
    const sponsor = await ask("staff.create_sponsor");
    expect((await pendingFor(db, founder, NOW)).map((a) => a.id)).toEqual(expect.arrayContaining([rules, sponsor]));
    await expect(approveAndExecute(db, { id: rules, approvedBy: founder }, ok, NOW, k)).resolves.toBe("done");
    await expect(approveAndExecute(db, { id: sponsor, approvedBy: founder }, ok, NOW, k)).resolves.toBe("done");
    expect(await audits("twoperson.approved_alone")).toBe(before + 2);
    // Rejecting your own request is not a decision: cancel it instead.
    await expect(rejectAction(db, { id: await ask(), rejectedBy: founder }, NOW, k)).rejects.toMatchObject({ code: "same_person" });
    expect(await verifyChain(db)).toMatchObject({ ok: true });
  });

  it("the only sponsor confirms a donation they recorded", async () => {
    const { id } = await recordDonation(db, donation(founder), NOW, k);
    expect((await listDonations(db, founder, { status: "unconfirmed", limit: 500 }, k)).find((d) => d.id === id)?.canConfirm).toBe(true);
    await confirmDonation(db, { id, confirmedBy: founder }, NOW, k);
    expect((await db.query("SELECT status, confirmed_by FROM donations WHERE id = $1", [id])).rows[0]).toEqual({ status: "confirmed", confirmed_by: founder });
    expect(await audits("donation.confirmed_alone")).toBeGreaterThan(0);
  });

  it("ends by itself when a second sponsor exists, and the database checks it too", async () => {
    const { id: soloDonation } = await recordDonation(db, donation(founder), NOW, k);
    await confirmDonation(db, { id: soloDonation, confirmedBy: founder }, NOW, k);
    const second = await makeStaff(db, "sponsor");
    try {
      expect(await soleHolder(db, founder, ["sponsor"])).toBe(false);
      expect(await soleHolder(db, founder, ["owner"])).toBe(true); // still the only owner
      const rules = await ask("rules.change");
      expect((await pendingFor(db, founder, NOW)).map((a) => a.id)).not.toContain(rules);
      await expect(approveAndExecute(db, { id: rules, approvedBy: founder }, ok, NOW, k)).rejects.toMatchObject({ code: "same_person" });
      await expect(db.query("UPDATE two_person_actions SET status = 'executed', decided_by = initiated_by WHERE id = $1", [rules])).rejects.toThrow(/second, different person/);
      await expect(approveAndExecute(db, { id: rules, approvedBy: second }, ok, NOW, k)).resolves.toBe("done");

      const { id } = await recordDonation(db, donation(founder), NOW, k);
      expect((await listDonations(db, founder, { status: "unconfirmed", limit: 500 }, k)).find((d) => d.id === id)?.canConfirm).toBe(false);
      await expect(confirmDonation(db, { id, confirmedBy: founder }, NOW, k)).rejects.toMatchObject({ code: "same_person" });
      await expect(db.query("UPDATE donations SET status = 'confirmed', confirmed_via = 'person', confirmed_by = recorded_by, confirmed_at = now() WHERE id = $1", [id])).rejects.toThrow(/second, different person/);
      // A donation rightly confirmed alone earlier is not made invalid: rewriting it unchanged is accepted.
      await expect(db.query("UPDATE donations SET confirmed_by = confirmed_by WHERE id = $1", [soloDonation])).resolves.toBeDefined();
      await confirmDonation(db, { id, confirmedBy: second }, NOW, k);
    } finally {
      await db.query("UPDATE users SET status = 'deactivated' WHERE person_id = $1", [second]);
    }
    expect(await soleHolder(db, founder, ["sponsor"])).toBe(true); // back to one sponsor
  });

  it("a person who holds none of the roles is never a sole holder", async () => {
    const admin = await makeStaff(db, "admin");
    expect(await soleHolder(db, admin, ["sponsor"])).toBe(false);
  });
});
