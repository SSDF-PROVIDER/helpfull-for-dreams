import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { billReminderTimes, runBillClocks, startBillClock, uploadBill } from "../bills";
import { claimBlocks } from "../claim-checks";
import { getClaim } from "../claims";
import { academicYearStart, sendLifecycleNotices } from "../lifecycle";
import { confirmPayment, recordPayment } from "../payments";
import { ruleSetVersion } from "../settings";
import { addIstDays, istDate } from "../time";
import { withTransaction } from "../tx";
import { hasDb, k, testPool } from "./helpers";
import { readyClaim, resumeIfPaused, scanner, utr } from "./payments-helper";
import { jpeg } from "./files";
import { makeStaff } from "./students-helper";

const HOUR = 3_600_000;

describe.skipIf(!hasDb)("advance bill clock, reminders and blocks (#71)", () => {
  const db = testPool();
  beforeEach(() => resumeIfPaused(db));
  afterAll(async () => { await resumeIfPaused(db); await db.end(); });

  /** An advance paid and confirmed at `t0` (day 0). */
  async function paidAdvance(t0 = new Date()) {
    const r = await readyClaim(db, { amountRupees: 2000, claimType: "advance" });
    const [payer, checker] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")];
    const { paymentId } = await recordPayment(db, { claimId: r.claim.id, paidBy: payer, utr: utr(), mode: "imps", paidOn: istDate(new Date()), amountPaise: r.due, fromAccount: "Trust SB" }, {}, new Date(), { scanner }, k);
    await confirmPayment(db, { paymentId, confirmedBy: checker }, t0, k);
    return { ...r, t0 };
  }
  const clock = async (id: string) => (await db.query<{ bill_due_at: Date; bill_clock_paused_at: Date | null }>("SELECT bill_due_at, bill_clock_paused_at FROM claims WHERE id = $1", [id])).rows[0]!;
  const notes = async (student: string, template: string) =>
    (await db.query<{ id: string; dedupe_key: string }>("SELECT id, dedupe_key FROM notifications WHERE person_id = $1 AND template = $2 ORDER BY created_at", [student, template])).rows;
  const status = async (id: string) => (await getClaim(db, id))!.status;
  /** The claim's own bill window (other test files change the rules; a claim keeps the version it was submitted under). */
  const graceOf = async (id: string) => (await ruleSetVersion(db, (await getClaim(db, id))!.ruleVersion))!.values.bill_grace_days;
  const blockCodes = async (student: string, at: Date, o: { claimType?: "advance" | "reimbursement"; emergency?: boolean } = {}) =>
    (await claimBlocks(db, student, o, at)).map((b) => b.code);

  it("day 13 and day 14 are allowed; from the first moment of day 15 new claims are blocked (not Emergency), then BILL OVERDUE", async () => {
    const { s, claim, t0 } = await paidAdvance();
    const { bill_due_at } = await clock(claim.id);
    const grace = await graceOf(claim.id);
    expect(bill_due_at).toEqual(addIstDays(t0, grace + 1)); // the end of the last day (day 14 by default), India time
    expect(await notes(s.personId, "bill.upload_within")).toHaveLength(1);

    const day13 = new Date(addIstDays(t0, grace - 1).getTime() + 10 * HOUR);
    const lastMinute = new Date(bill_due_at.getTime() - 60_000); // 11:59 PM on day 14
    expect(await blockCodes(s.personId, day13)).toEqual([]);
    expect(await blockCodes(s.personId, lastMinute)).toEqual([]);
    // Day 15: blocked at once, before any job has run; an Emergency is never blocked by bills.
    expect(await blockCodes(s.personId, bill_due_at)).toEqual(["bill_overdue"]);
    expect(await blockCodes(s.personId, bill_due_at, { emergency: true })).toEqual([]);
    expect(await status(claim.id)).toBe("paid");

    // Reminders: halfway, then 2 days before the end (day 7 and day 12 of 14; the second also by SMS), each once.
    const t = billReminderTimes(bill_due_at, grace);
    expect(billReminderTimes(addIstDays(t0, 15), 14)).toEqual({ first: addIstDays(t0, 7), second: addIstDays(t0, 12) });
    await runBillClocks(db, new Date(t.first.getTime() - 60_000), k);
    expect(await notes(s.personId, "bill.reminder")).toHaveLength(0);
    await runBillClocks(db, t.first, k);
    await runBillClocks(db, new Date(t.first.getTime() + HOUR), k);
    expect(await notes(s.personId, "bill.reminder")).toHaveLength(1);
    await runBillClocks(db, t.second!, k);
    const soon = await notes(s.personId, "bill.due_soon");
    expect(soon).toHaveLength(1);
    const channels = (await db.query<{ channel: string }>("SELECT channel FROM notification_deliveries WHERE notification_id = $1 ORDER BY channel", [soon[0]!.id])).rows.map((r) => r.channel);
    expect(channels).toContain("sms");

    await runBillClocks(db, lastMinute, k);
    expect(await status(claim.id)).toBe("paid");
    await runBillClocks(db, bill_due_at, k);
    expect(await status(claim.id)).toBe("bill_overdue");
    expect(await notes(s.personId, "claims.blocked")).toHaveLength(1);
    await runBillClocks(db, new Date(bill_due_at.getTime() + HOUR), k);
    expect(await notes(s.personId, "claims.blocked")).toHaveLength(1);
  });

  it("a reminder that failed to send stops the clock; once one gets through, the deadline moves on by the time lost", async () => {
    const { s, claim } = await paidAdvance();
    const due0 = (await clock(claim.id)).bill_due_at;
    const day7 = billReminderTimes(due0, await graceOf(claim.id)).first;
    await runBillClocks(db, day7, k);
    const [first] = await notes(s.personId, "bill.reminder");
    // Email is down: the dispatcher gives up on the day-7 reminder.
    await db.query("UPDATE notification_deliveries SET status = 'failed', error = 'smtp down' WHERE notification_id = $1", [first!.id]);
    const day8 = addIstDays(day7, 1);
    await runBillClocks(db, day8, k);
    expect((await clock(claim.id)).bill_clock_paused_at).toEqual(day8);
    const resend = await notes(s.personId, "bill.reminder");
    expect(resend).toHaveLength(2); // sent again
    // While it stands still nothing is blocked and nothing moves, even past the old deadline.
    expect(await blockCodes(s.personId, due0)).toEqual([]);
    await runBillClocks(db, due0, k);
    expect(await status(claim.id)).toBe("paid");
    expect(await notes(s.personId, "bill.reminder")).toHaveLength(2); // one resend at a time

    // The resend got through on day 17: the clock runs again with the 9 days it stood still added.
    await db.query("UPDATE notification_deliveries SET status = 'sent', sent_at = $2 WHERE notification_id = $1", [resend[1]!.id, addIstDays(due0, 2)]);
    const day17 = addIstDays(due0, 2); // after the old deadline
    await runBillClocks(db, day17, k);
    const after = await clock(claim.id);
    expect(after.bill_clock_paused_at).toBeNull();
    expect(after.bill_due_at).toEqual(new Date(due0.getTime() + (day17.getTime() - day8.getTime())));
    expect(await blockCodes(s.personId, new Date(after.bill_due_at.getTime() - 1))).toEqual([]);
    expect(await blockCodes(s.personId, after.bill_due_at)).toEqual(["bill_overdue"]);
  });

  it("a payment made again after a return starts a new clock with its own reminders; old failures do not pause it", async () => {
    const { s, claim } = await paidAdvance();
    const first = await clock(claim.id);
    const grace = await graceOf(claim.id);
    await runBillClocks(db, billReminderTimes(first.bill_due_at, grace).first, k);
    const [old] = await notes(s.personId, "bill.reminder");
    await db.query("UPDATE notification_deliveries SET status = 'failed', error = 'smtp down' WHERE notification_id = $1", [old!.id]);
    // The bank returned the money; it was paid again and confirmed a few days later (day 0 again).
    const t1 = addIstDays(first.bill_due_at, -2);
    await withTransaction(db, async (c) => { await startBillClock(c, (await getClaim(c, claim.id))!, t1, k); });
    const second = await clock(claim.id);
    expect(second.bill_due_at).toEqual(addIstDays(t1, grace + 1));
    await runBillClocks(db, billReminderTimes(second.bill_due_at, grace).first, k);
    expect(second.bill_clock_paused_at).toBeNull();
    expect((await clock(claim.id)).bill_clock_paused_at).toBeNull();
    expect(await notes(s.personId, "bill.reminder")).toHaveLength(2); // the new clock's own reminder
  });

  it("uploading the bill lifts the block provisionally; it is refused before the payment is confirmed and for other claims", async () => {
    const { s, claim } = await paidAdvance();
    const due = (await clock(claim.id)).bill_due_at;
    await runBillClocks(db, due, k);
    expect(await status(claim.id)).toBe("bill_overdue");
    expect(await blockCodes(s.personId, due)).toEqual(["bill_overdue"]);

    await expect(uploadBill(db, { studentPersonId: (await makeStaff(db, "sponsor")), claimId: claim.id, file: jpeg("bill") }, {}, due, { scanner }, k)).rejects.toMatchObject({ code: "not_found" });
    await uploadBill(db, { studentPersonId: s.personId, claimId: claim.id, file: jpeg("bill") }, {}, due, { scanner }, k);
    expect(await status(claim.id)).toBe("bill_submitted");
    expect(await blockCodes(s.personId, due)).toEqual([]); // provisionally lifted
    expect(await blockCodes(s.personId, due, { claimType: "advance" })).toEqual(["unbilled_advance"]); // not verified yet (#72)
    const doc = await db.query("SELECT 1 FROM documents WHERE subject_type = 'claim' AND subject_id = $1 AND kind = 'bill'", [claim.id]);
    expect(doc.rows).toHaveLength(1);
    await expect(uploadBill(db, { studentPersonId: s.personId, claimId: claim.id, file: jpeg("bill 2") }, {}, due, { scanner }, k)).rejects.toMatchObject({ code: "not_open" });

    // Still being confirmed: the 14 days have not started, so there is nothing to upload against yet.
    const r = await readyClaim(db, { amountRupees: 900, claimType: "advance" });
    await recordPayment(db, { claimId: r.claim.id, paidBy: await makeStaff(db, "sponsor"), utr: utr(), mode: "imps", paidOn: istDate(new Date()), amountPaise: r.due, fromAccount: "Trust SB" }, {}, new Date(), { scanner }, k);
    await expect(uploadBill(db, { studentPersonId: r.s.personId, claimId: r.claim.id, file: jpeg("bill") }, {}, new Date(), { scanner }, k)).rejects.toMatchObject({ code: "not_open" });
    // A reimbursement came with its bill.
    const reimb = await readyClaim(db, { amountRupees: 900 });
    await expect(uploadBill(db, { studentPersonId: reimb.s.personId, claimId: reimb.claim.id, file: jpeg("bill") }, {}, new Date(), { scanner }, k)).rejects.toMatchObject({ code: "not_advance" });
  });

  it("before graduation the student and the approver are reminded of the open bill", async () => {
    const { s, claim } = await paidAdvance();
    const year = 2150 + Math.floor(Math.random() * 40); // final year far ahead, different on each run
    await db.query("UPDATE students SET passing_year = $2 WHERE person_id = $1", [s.personId, year]);
    const rollover = academicYearStart(year + 1, 6);
    await sendLifecycleNotices(db, new Date(rollover.getTime() - 29 * 86_400_000));
    const toStudent = await notes(s.personId, "bills.open_before_graduation");
    expect(toStudent).toHaveLength(1);
    const approver = (await db.query<{ actor_person_id: string }>("SELECT actor_person_id FROM claim_events WHERE claim_id = $1 AND to_status = 'approved'", [claim.id])).rows[0]!.actor_person_id;
    expect(await notes(approver, "bills.student_graduating")).toHaveLength(1);
  });
});
