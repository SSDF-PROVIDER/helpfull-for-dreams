import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { cancelClaim, createDraft, getClaim, moveClaim, runClaimTimers } from "../claims";
import type { Actor } from "../claims";
import { confirmDonation, recordDonation } from "../donations";
import { alertIfPoolLow, checkPool, fundApprovedClaim, fundsQueue, processFundsQueue } from "../funds";
import { move, poolSummary, reverse, sourceBalances, verifyLedger } from "../ledger";
import { rupees } from "../money";
import { approveRuleChange, currentRuleSet, proposeRuleChange } from "../settings";
import { DAY_MS } from "../time";
import { withTransaction } from "../tx";
import { hasDb, k, testPool } from "./helpers";
import { approvedClaim, makeCategory } from "./claims-helper";
import type { CategoryKind } from "./claims-helper";
import { addToPool } from "./money-helper";
import { makeStaff, makeStudent } from "./students-helper";

describe.skipIf(!hasDb)("reservation and waiting-for-funds queue (#61)", () => {
  const db = testPool();
  afterAll(() => db.end());
  const system: Actor = { kind: "system" };
  const approved = (amountRupees: number, at: Date, kind: CategoryKind = "normal") => approvedClaim(db, { amountRupees, at, kind });
  const fund = (claimId: string, now = new Date()) => withTransaction(db, (c) => fundApprovedClaim(c, { claimId, actor: system }, now, k));
  const status = async (id: string) => (await getClaim(db, id))!.status;
  const reserved = async (id: string) => (await sourceBalances(db, "claim", id)).reserved ?? 0;
  const addMoney = (paise: number) => addToPool(db, paise);
  /** The test database is shared: start each test with an empty queue and an empty pool. */
  async function clean() {
    const { rows } = await db.query<{ id: string }>("SELECT id FROM claims WHERE status = 'waiting_for_funds'");
    for (const r of rows) await moveClaim(db, { claimId: r.id, to: "cancelled", actor: system, reason: "test clean-up" }, new Date(), k);
    const { availablePaise } = await poolSummary(db);
    if (availablePaise > 0) await withTransaction(db, (c) => move(c, { kind: "test.drain", createdBy: null, from: "trust_bank", to: "bank_charges", amountPaise: availablePaise }));
  }
  const t = (minutes: number) => new Date(Date.UTC(2026, 11, 5, 6, minutes));

  it("an approved claim with money in the pool is set aside and READY TO PAY", async () => {
    await clean();
    await addMoney(rupees(5000));
    const c = await approved(3000, t(0));
    expect(await fund(c.id)).toBe("ready_to_pay");
    expect(await reserved(c.id)).toBe(rupees(3000));
    expect((await poolSummary(db)).availablePaise).toBe(rupees(2000));
  });

  it("without enough money it waits, with nothing set aside", async () => {
    await clean();
    await addMoney(rupees(1000));
    const c = await approved(3000, t(0));
    expect(await fund(c.id)).toBe("waiting_for_funds");
    expect(await reserved(c.id)).toBe(0);
    expect((await poolSummary(db)).availablePaise).toBe(rupees(1000));
  });

  it("the queue is served Emergency first, then oldest approval", async () => {
    await clean();
    const a = await approved(2000, t(1));
    const b = await approved(3000, t(2));
    const e = await approved(1000, t(3), "emergency");
    for (const c of [a, b, e]) expect(await fund(c.id)).toBe("waiting_for_funds");
    expect((await fundsQueue(db)).map((q) => q.ref)).toEqual([e.ref, a.ref, b.ref]);

    await addMoney(rupees(3500)); // enough for E and A, not B
    expect(await processFundsQueue(db, new Date(), k)).toEqual({ funded: [e.ref, a.ref], stillWaiting: 1 });
    expect([await status(e.id), await status(a.id), await status(b.id)]).toEqual(["ready_to_pay", "ready_to_pay", "waiting_for_funds"]);
    await addMoney(rupees(2500)); // ₹500 left + ₹2,500 = B
    expect(await processFundsQueue(db, new Date(), k)).toEqual({ funded: [b.ref], stillWaiting: 0 });
    expect(await processFundsQueue(db, new Date(), k)).toEqual({ funded: [], stillWaiting: 0 }); // safe to run again
    expect(await verifyLedger(db)).toMatchObject({ ok: true });
  });

  it("a claim too big for the money is passed over, so smaller ones behind it are paid and the money is used", async () => {
    await clean();
    const [asha, ravi, meena] = [await approved(5000, t(1)), await approved(1000, t(2)), await approved(1500, t(3))];
    for (const c of [asha, ravi, meena]) expect(await fund(c.id)).toBe("waiting_for_funds");
    await addMoney(rupees(3000));
    expect(await processFundsQueue(db, new Date(), k)).toEqual({ funded: [ravi.ref, meena.ref], stillWaiting: 1 });
    expect(await status(asha.id)).toBe("waiting_for_funds"); // still first in line
    expect((await fundsQueue(db))[0]).toMatchObject({ ref: asha.ref, protected: false });
    // A new approval that fits is paid too: nothing older that it would also cover is waiting.
    const small = await approved(400, t(4));
    expect(await fund(small.id)).toBe("ready_to_pay");
    expect((await poolSummary(db)).availablePaise).toBe(rupees(100));
  });

  it("once a claim has waited 14 days, nobody behind it is paid before it", async () => {
    await clean();
    const days = (await currentRuleSet(db)).values.queue_protect_days;
    const now = new Date();
    const longAgo = new Date(now.getTime() - (days + 1) * DAY_MS);
    const asha = await approved(5000, longAgo);
    expect(await fund(asha.id, longAgo)).toBe("waiting_for_funds");
    const ravi = await approved(1000, now);
    await addMoney(rupees(3000));
    // Ravi would fit, but Asha has waited long enough: Ravi waits behind her.
    expect(await fund(ravi.id, now)).toBe("waiting_for_funds");
    expect((await getClaim(db, ravi.id))!.statusChangedAt).toEqual(now);
    expect(await processFundsQueue(db, now, k)).toEqual({ funded: [], stillWaiting: 2 });
    expect((await fundsQueue(db, now)).map((q) => [q.ref, q.protected])).toEqual([[asha.ref, true], [ravi.ref, false]]);
    // Once there is enough for her, she is paid, then whoever fits behind her.
    await addMoney(rupees(3000));
    expect(await processFundsQueue(db, now, k)).toEqual({ funded: [asha.ref, ravi.ref], stillWaiting: 0 });
    expect((await poolSummary(db)).availablePaise).toBe(0);
  });

  it("an Emergency that does not fit is passed over like any claim until it is protected", async () => {
    await clean();
    const e = await approved(4000, t(1), "emergency");
    expect(await fund(e.id)).toBe("waiting_for_funds");
    await addMoney(rupees(1000));
    const n = await approved(1000, t(2));
    expect(await fund(n.id)).toBe("ready_to_pay");
    expect(await status(e.id)).toBe("waiting_for_funds");
  });

  it("with the setting at 0 days the line is strict again: nobody is ever passed over", async () => {
    const setProtect = async (days: number) => {
      const [a, b] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")];
      await approveRuleChange(db, { id: await proposeRuleChange(db, { proposedBy: a, changes: { queue_protect_days: days }, reason: "test" }, new Date(), k), approvedBy: b }, new Date(), k);
    };
    const before = (await currentRuleSet(db)).values.queue_protect_days;
    await setProtect(0);
    try {
      await clean();
      const big = await approved(5000, t(1));
      expect(await fund(big.id)).toBe("waiting_for_funds");
      await addMoney(rupees(3000));
      const small = await approved(1000, t(2));
      expect(await fund(small.id)).toBe("waiting_for_funds"); // it fits, but the big claim is ahead
      expect(await processFundsQueue(db, new Date(), k)).toEqual({ funded: [], stillWaiting: 2 });
    } finally {
      await setProtect(before);
    }
  });

  it("two approvals at once, money for one: one is ready to pay, the other waits", async () => {
    await clean();
    await addMoney(rupees(1000));
    const [x, y] = [await approved(1000, t(0)), await approved(1000, t(0))];
    const results = await Promise.all([fund(x.id), fund(y.id)]);
    expect(results.sort()).toEqual(["ready_to_pay", "waiting_for_funds"]);
    expect((await poolSummary(db)).availablePaise).toBe(0);
  });

  it("a confirmed donation serves the queue at once", async () => {
    await clean();
    const c = await approved(2500, t(0));
    expect(await fund(c.id)).toBe("waiting_for_funds");
    const [s1, s2] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")];
    const d = await recordDonation(db, { recordedBy: s1, donor: { name: "Test Donor" }, amountPaise: rupees(2500), mode: "upi", bankReference: `Q${randomUUID().slice(0, 12)}`, receivedOn: "2026-12-04" }, new Date("2026-12-05T06:00:00Z"), k);
    expect(await status(c.id)).toBe("waiting_for_funds"); // unconfirmed money does not count
    await confirmDonation(db, { id: d.id, confirmedBy: s2 }, new Date(), k);
    expect(await status(c.id)).toBe("ready_to_pay");
  });

  it("cancelling a claim that is ready to pay gives its money back to the pool", async () => {
    await clean();
    await addMoney(rupees(1200));
    const c = await approved(1200, t(0));
    await fund(c.id);
    expect((await poolSummary(db)).availablePaise).toBe(0);
    await cancelClaim(db, { claimId: c.id, studentPersonId: c.student }, new Date(), k);
    expect(await reserved(c.id)).toBe(0);
    expect((await poolSummary(db)).availablePaise).toBe(rupees(1200));
  });

  it("the 60-day clock expires a waiting claim; it held no money", async () => {
    await clean();
    const now = new Date();
    const c = await approved(9000, now);
    await fund(c.id, now);
    const days = (await currentRuleSet(db)).values.waiting_for_funds_expiry_days;
    await runClaimTimers(db, new Date(now.getTime() + (days + 1) * DAY_MS), k);
    expect(await status(c.id)).toBe("expired");
    expect(await sourceBalances(db, "claim", c.id)).toEqual({});
  });

  it("a course claim sets aside only the first part", async () => {
    await clean();
    await addMoney(rupees(50_000));
    const c = await approved(10_000, t(0), "course");
    await fund(c.id);
    const pct = (await currentRuleSet(db)).values.course_first_part_pct; // 60 by default
    expect(await reserved(c.id)).toBe(Math.floor(rupees(10_000) * pct / 100));
    // The share the claim was submitted with decides it (the 40% option), not the rules in force now.
    const forty = await approved(10_000, t(0), "course");
    await db.query("UPDATE claims SET first_part_pct = 40, proof_due_at = now() + interval '90 days' WHERE id = $1", [forty.id]);
    await fund(forty.id);
    expect(await reserved(forty.id)).toBe(rupees(4_000));
  });

  it("only an approved claim can be funded", async () => {
    const s = await makeStudent(db);
    const d = await createDraft(db, { studentPersonId: s.personId, categoryId: await makeCategory(db), claimType: "reimbursement", amountRequestedPaise: rupees(10) }, new Date(), k);
    await expect(fund(d.id)).rejects.toMatchObject({ code: "not_approved" });
  });

  it("sponsors are told once a day when the pool is low (below the level, or two weeks of payments)", async () => {
    await clean();
    const level = (await currentRuleSet(db)).values.low_pool_alert_paise;
    await addMoney(level - 100);
    const day = new Date("2031-03-03T04:00:00Z"); // a day no other test uses, for the once-a-day key
    const check = await checkPool(db, day);
    expect(check).toMatchObject({ low: true, availablePaise: level - 100 });
    expect(check.thresholdPaise).toBeGreaterThanOrEqual(level);
    const sponsor = await makeStaff(db, "sponsor");
    const first = await alertIfPoolLow(db, day);
    expect(first.alerted).toBeGreaterThan(0);
    expect((await alertIfPoolLow(db, day)).alerted).toBe(0);
    const { rows } = await db.query("SELECT 1 FROM notifications WHERE person_id = $1 AND template = 'pool.low'", [sponsor]);
    expect(rows).toHaveLength(1);

    // Two weeks of payments raise the level: pay out heavily, then even a pool above the set level is low.
    await addMoney(level * 10);
    expect((await checkPool(db, new Date())).low).toBe(false);
    const paid = await withTransaction(db, (c) => move(c, { kind: "test.payment", createdBy: null, from: "trust_bank", to: "payments_unconfirmed", amountPaise: level * 9 }));
    try {
      const after = await checkPool(db, new Date()); // about 2 x level left; two weeks of payments >= 4.5 x level
      expect(after.twoWeeksOfPaymentsPaise).toBeGreaterThanOrEqual(level * 4.5);
      expect(after.availablePaise).toBeGreaterThan(level);
      expect(after.low).toBe(true);
    } finally {
      // This payment belongs to no claim: undone, so the shared database's payments all do (the impact report checks they tie, #77).
      await withTransaction(db, (c) => reverse(c, { transactionId: paid, kind: "test.payment_undone", createdBy: null }));
    }
  });
});
