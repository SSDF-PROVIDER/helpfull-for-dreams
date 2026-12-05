import { afterAll, describe, expect, it } from "vitest";
import { approveResume, currentPause, dailyLimit, pausePayments, paymentsDelayedFor, requestResume } from "../payment-safety";
import { openForPayment, readyToPay, recordPayment, reviewAccountHold } from "../payments";
import type { RecordInput } from "../payments";
import { currentRuleSet } from "../settings";
import { approvePending } from "../staff-admin";
import { DAY_MS, istDate } from "../time";
import { hasDb, k, testPool } from "./helpers";
import { readyClaim, scanner, utr } from "./payments-helper";
import { makeStaff } from "./students-helper";
import { expectTruncateRefused } from "./truncate-helper";

describe.skipIf(!hasDb)("pause switch and payment limits (#67)", () => {
  const db = testPool();
  /** Leaves payments running for the test files after this one, whatever happened here. */
  async function resumeIfPaused() {
    if (!(await currentPause(db))) return;
    const [a, b] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")];
    const pending = (await db.query<{ id: string }>("SELECT id FROM two_person_actions WHERE kind = 'payments.resume' AND status = 'pending'")).rows[0];
    await approveResume(db, { id: pending?.id ?? await requestResume(db, { sponsorPersonId: a, reason: "test clean-up" }, new Date(), k), approvedBy: b }, new Date(), k);
  }
  afterAll(async () => { await resumeIfPaused(); await db.end(); });

  // Each test pays on its own day in the future, so today's totals and counts are its own; each run picks its own
  // stretch of days, so running the tests again on the same database finds them empty.
  const base = Date.UTC(2031, 0, 1, 6, 0) + Math.floor(Math.random() * 5000) * 30 * DAY_MS;
  const day = (n: number) => new Date(base + n * DAY_MS);
  const pay = (claimId: string, paidBy: string, amountPaise: number, at: Date, over: Partial<RecordInput> = {}) =>
    recordPayment(db, { claimId, paidBy, utr: utr(), mode: "imps", paidOn: istDate(at), amountPaise, fromAccount: "Trust SB ...4321", ...over }, {}, at, { scanner }, k);
  const item = async (claimId: string, viewer: string, at: Date) => (await readyToPay(db, viewer, at, k)).find((i) => i.claimId === claimId)!;

  it("one sponsor pauses: Ready to pay locks, Pay and recording are refused; a payment already on its way is still recorded", async () => {
    await resumeIfPaused();
    const at = day(5);
    const [s1, s2] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")];
    const inFlight = await readyClaim(db, { amountRupees: 700 });
    const waiting = await readyClaim(db, { amountRupees: 800 });
    await openForPayment(db, { claimId: inFlight.claim.id, sponsorPersonId: s1 }, at, k); // s1 is paying it in net banking

    await expect(pausePayments(db, { sponsorPersonId: s2, reason: "" })).rejects.toMatchObject({ code: "invalid" });
    expect(await pausePayments(db, { sponsorPersonId: s2, reason: "wrong account paid yesterday" }, {}, at, k)).toMatchObject({ alreadyPaused: false });
    expect(await pausePayments(db, { sponsorPersonId: s1, reason: "me too" }, {}, at, k)).toMatchObject({ alreadyPaused: true }); // one pause at a time

    expect(await item(waiting.claim.id, s1, at)).toMatchObject({ hold: "Payments are paused", holdCode: "paused" });
    expect([await paymentsDelayedFor(db, "ready_to_pay"), await paymentsDelayedFor(db, "settled")]).toEqual([true, false]); // what the student sees
    await expect(openForPayment(db, { claimId: waiting.claim.id, sponsorPersonId: s1 }, at, k)).rejects.toMatchObject({ code: "paused", status: 423 });
    await expect(pay(waiting.claim.id, s1, waiting.due, at)).rejects.toMatchObject({ code: "paused" });
    // s1 pressed Pay before the pause: the money may already have left, so it must be recorded.
    await pay(inFlight.claim.id, s1, inFlight.due, at);
    const told = await db.query("SELECT 1 FROM notifications WHERE template = 'payments.state_changed' AND person_id = $1", [s1]);
    expect(told.rows.length).toBeGreaterThan(0);
  });

  it("resuming needs two different sponsors", async () => {
    const [s1, s2] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")];
    if (!(await currentPause(db))) await pausePayments(db, { sponsorPersonId: s1, reason: "checking the statement" }, {}, new Date(), k);
    await db.query("UPDATE two_person_actions SET status = 'cancelled' WHERE kind = 'payments.resume' AND status = 'pending'"); // a request left by an earlier test
    const id = await requestResume(db, { sponsorPersonId: s1, reason: "statement checked, all fine" }, new Date(), k);
    await expect(requestResume(db, { sponsorPersonId: s2, reason: "again" }, new Date(), k)).rejects.toMatchObject({ code: "already_requested" });
    await expect(approvePending(db, { id, approvedBy: s1 }, {}, new Date(), k)).rejects.toMatchObject({ code: "same_person" });
    expect(await currentPause(db)).not.toBeNull();
    expect(await approvePending(db, { id, approvedBy: s2 }, {}, new Date(), k)).toEqual({ kind: "payments.resume" });
    expect(await currentPause(db)).toBeNull();
    await expect(requestResume(db, { sponsorPersonId: s1, reason: "nothing to resume" }, new Date(), k)).rejects.toMatchObject({ code: "not_paused" });
    // The database holds the same rule, and keeps the history.
    const row = (await db.query("SELECT resumed_by, resume_approved_by FROM payment_pauses WHERE resume_action_id = $1", [id])).rows[0];
    expect(row).toEqual({ resumed_by: s1, resume_approved_by: s2 });
    await expect(db.query("UPDATE payment_pauses SET reason = 'x' WHERE resume_action_id = $1", [id])).rejects.toThrow(/resumed, once/);
    await expectTruncateRefused(db, "payment_pauses");
  });

  it("today's limit stops a payment that would pass it, and tells the sponsors", async () => {
    const at = day(7);
    const [s1, s2] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")];
    const big = await readyClaim(db, { amountRupees: 60_000 });
    const next = await readyClaim(db, { amountRupees: 50_000 });
    await openForPayment(db, { claimId: big.claim.id, sponsorPersonId: s1 }, at, k);
    // ₹60,000 is being paid, so ₹40,000 is left of the ₹1,00,000 limit (whoever is paying it).
    expect(await dailyLimit(db, at)).toMatchObject({ usedPaise: big.due, leftPaise: 10_000_000 - big.due });
    expect(await item(next.claim.id, s2, at)).toMatchObject({ holdCode: "limit_reached" });
    await expect(openForPayment(db, { claimId: next.claim.id, sponsorPersonId: s2 }, at, k)).rejects.toMatchObject({ code: "limit_reached", extra: { leftPaise: 10_000_000 - big.due } });
    await pay(big.claim.id, s1, big.due, at);
    await expect(pay(next.claim.id, s2, next.due, at)).rejects.toMatchObject({ code: "limit_reached" });
    const alerts = await db.query("SELECT 1 FROM notifications WHERE template = 'payments.limit_reached' AND person_id = $1", [s2]);
    expect(alerts.rows).toHaveLength(1); // once a day, though it was refused twice
    // The next day the limit starts again.
    await openForPayment(db, { claimId: next.claim.id, sponsorPersonId: s2 }, new Date(at.getTime() + DAY_MS), k);
  });

  it("the same bank account paid 3 times in 7 days is held until a sponsor reviews it", async () => {
    const at = day(11);
    const sponsor = await makeStaff(db, "sponsor");
    const shared = `9${String(Date.now()).slice(-11)}`; // four students give the same account
    for (let i = 0; i < 3; i++) {
      const c = await readyClaim(db, { amountRupees: 500, accountNumber: shared });
      await pay(c.claim.id, sponsor, c.due, new Date(at.getTime() + i * 3_600_000));
    }
    const fourth = await readyClaim(db, { amountRupees: 500, accountNumber: shared });
    const later = new Date(at.getTime() + 4 * 3_600_000);
    expect(await item(fourth.claim.id, sponsor, later)).toMatchObject({ holdCode: "account_hold" });
    await expect(openForPayment(db, { claimId: fourth.claim.id, sponsorPersonId: sponsor }, later, k)).rejects.toMatchObject({ code: "account_hold", extra: { recent: 3 } });
    await expect(reviewAccountHold(db, { claimId: fourth.claim.id, sponsorPersonId: sponsor, note: "" }, later, k)).rejects.toMatchObject({ code: "invalid" });
    await reviewAccountHold(db, { claimId: fourth.claim.id, sponsorPersonId: sponsor, note: "hostel warden's account, confirmed by phone" }, later, k);
    expect(await item(fourth.claim.id, sponsor, later)).toMatchObject({ hold: null, holdCode: null });
    await openForPayment(db, { claimId: fourth.claim.id, sponsorPersonId: sponsor }, later, k);
    await pay(fourth.claim.id, sponsor, fourth.due, later);
    // A week on, the account is no longer held.
    const fifth = await readyClaim(db, { amountRupees: 500, accountNumber: shared });
    expect(await item(fifth.claim.id, sponsor, new Date(later.getTime() + 8 * DAY_MS))).toMatchObject({ holdCode: null });
    // An account paid once is not held.
    const other = await readyClaim(db, { amountRupees: 500 });
    await expect(reviewAccountHold(db, { claimId: other.claim.id, sponsorPersonId: sponsor, note: "not needed" }, later, k)).rejects.toMatchObject({ code: "not_held" });
  });

  it("past the manual-payment count for the day, sponsors are told once", async () => {
    const at = day(15);
    const sponsor = await makeStaff(db, "sponsor");
    const most = (await currentRuleSet(db)).values.manual_payments_per_day; // 15
    for (let i = 0; i <= most; i++) {
      const c = await readyClaim(db, { amountRupees: 100 });
      await pay(c.claim.id, sponsor, c.due, new Date(at.getTime() + i * 60_000));
    }
    const told = await db.query("SELECT 1 FROM notifications WHERE template = 'payments.many_manual' AND person_id = $1", [sponsor]);
    expect(told.rows).toHaveLength(1);
  }, 180_000);
});
