import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { getClaim } from "../claims";
import { ticketThread } from "../messaging";
import { latestPayment, notReceivedState, paymentOfTicket, reportNotReceived } from "../not-received";
import { recordPayment } from "../payments";
import { currentRuleSet } from "../settings";
import { DAY_MS, istDate } from "../time";
import { paidAdvance } from "./bills-helper";
import { hasDb, k, testPool } from "./helpers";
import { readyClaim, resumeIfPaused, scanner, utr } from "./payments-helper";
import { makeStaff } from "./students-helper";

describe.skipIf(!hasDb)("'Not received' (#63)", () => {
  const db = testPool();
  beforeEach(() => resumeIfPaused(db));
  afterAll(async () => {
    // Each report tells every sponsor; what this file queued is set aside so a later file that sends the queue need not send it all.
    await db.query("UPDATE notification_deliveries d SET status = 'skipped', error = 'left by the not-received test' FROM notifications n WHERE n.id = d.notification_id AND d.status = 'queued' AND n.template = 'ticket.not_received'");
    await resumeIfPaused(db);
    await db.end();
  });
  const days = async () => (await currentRuleSet(db)).values.not_received_after_days;
  const inbox = async (person: string, template: string) => (await db.query("SELECT 1 FROM notifications WHERE person_id = $1 AND template = $2", [person, template])).rows.length;

  it("appears only after the set days; the report is a ticket naming the payment, with its reference and UTR; one open report per claim", async () => {
    const sponsor = await makeStaff(db, "sponsor");
    const a = await paidAdvance(db, { amountRupees: 1500 });
    const claim = (await getClaim(db, a.claim.id))!;
    const pay = (await latestPayment(db, claim.id))!;
    const from = new Date(pay.recordedAt.getTime() + (await days()) * DAY_MS);
    const early = new Date(from.getTime() - 60_000), later = new Date(from.getTime() + 60_000);

    expect(await notReceivedState(db, claim, early)).toMatchObject({ available: false, availableFrom: from, openTicketId: null });
    await expect(reportNotReceived(db, { studentPersonId: a.s.personId, claimId: claim.id }, early, k)).rejects.toMatchObject({ code: "too_early" });

    const { ticketId } = await reportNotReceived(db, { studentPersonId: a.s.personId, claimId: claim.id, note: "I checked my passbook twice" }, later, k);
    expect(await inbox(sponsor, "ticket.not_received")).toBe(1);
    const { ticket, messages } = await ticketThread(db, { ticketId, viewer: { personId: sponsor, role: "sponsor" } }, {}, k);
    expect(ticket).toMatchObject({ kind: "not_received", claimId: claim.id, status: "open" });
    expect(messages[0]!.body).toContain(`Payment ${pay.ref}`);
    expect(messages[0]!.body).toContain(`UTR ${pay.utr}`);
    expect(messages[0]!.body).toContain("I checked my passbook twice");
    expect(await paymentOfTicket(db, ticketId)).toMatchObject({ paymentId: pay.paymentId, utr: pay.utr, amountPaise: pay.amountPaise, status: "confirmed" });
    expect((await notReceivedState(db, claim, later))!.openTicketId).toBe(ticketId);
    await expect(reportNotReceived(db, { studentPersonId: a.s.personId, claimId: claim.id }, later, k)).rejects.toMatchObject({ code: "already_open" });
    // The payment it names stays as it was opened.
    await expect(db.query("UPDATE tickets SET payment_id = NULL WHERE id = $1", [ticketId])).rejects.toThrow(/payment cannot be changed/);
  });

  it("works while the payment is still unconfirmed; never on someone else's claim, nor on one with no payment", async () => {
    const r = await readyClaim(db, { amountRupees: 900, claimType: "advance" });
    await expect(reportNotReceived(db, { studentPersonId: r.s.personId, claimId: r.claim.id }, new Date(Date.now() + 30 * DAY_MS), k)).rejects.toMatchObject({ code: "not_paid" });
    const payer = await makeStaff(db, "sponsor");
    await recordPayment(db, { claimId: r.claim.id, paidBy: payer, utr: utr(), mode: "neft", paidOn: istDate(new Date()), amountPaise: r.due, fromAccount: "Trust SB" }, {}, new Date(), { scanner }, k);
    expect((await getClaim(db, r.claim.id))!.status).toBe("paid_unconfirmed");
    const later = new Date(Date.now() + ((await days()) + 1) * DAY_MS);
    const other = await paidAdvance(db);
    await expect(reportNotReceived(db, { studentPersonId: other.s.personId, claimId: r.claim.id }, later, k)).rejects.toMatchObject({ code: "not_found" });
    const { ticketId } = await reportNotReceived(db, { studentPersonId: r.s.personId, claimId: r.claim.id }, later, k);
    expect(await paymentOfTicket(db, ticketId)).toMatchObject({ status: "unconfirmed" });
  });

  it("only a 'not received' ticket can name a payment", async () => {
    const a = await paidAdvance(db);
    const pay = (await latestPayment(db, a.claim.id))!;
    await expect(db.query("INSERT INTO tickets (claim_id, student_person_id, kind, created_at, due_at, payment_id) VALUES ($1,$2,'help',now(),now() + interval '30 days',$3)", [a.claim.id, a.s.personId, pay.paymentId]))
      .rejects.toThrow(/tickets_payment_only_not_received/);
  });
});
