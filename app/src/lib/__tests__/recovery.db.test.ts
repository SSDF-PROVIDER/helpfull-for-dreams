import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { runBillClocks } from "../bills";
import { CURRENT_DECLARATION } from "../declaration";
import { submitDraft } from "../claim-form";
import { claimNotes, getClaim, moveClaim } from "../claims";
import { confirmPayment, recordPayment } from "../payments";
import { isStudentFlagged } from "../fraud";
import { fundApprovedClaim } from "../funds";
import { sourceBalances } from "../ledger";
import { rupees } from "../money";
import { runProofClocks } from "../course-proof";
import { decideUnaccounted, listUnaccounted, noteFollowUp, requestWriteOff, runRecoveryClocks, unaccountedOf } from "../recovery";
import { approvePending } from "../staff-admin";
import { confirmStudentReturn, recordStudentReturn } from "../student-returns";
import { addIstDays, istDate } from "../time";
import { withTransaction } from "../tx";
import { paidAdvance } from "./bills-helper";
import { categoryWith, readyReimbursement } from "./claim-flow-helper";
import { approvedClaim } from "./claims-helper";
import { hasDb, k, testPool } from "./helpers";
import { addToPool } from "./money-helper";
import { readyClaim, resumeIfPaused, scanner, utr } from "./payments-helper";
import { makeStaff } from "./students-helper";

describe.skipIf(!hasDb)("money never accounted for: recovery and write-off (#73)", () => {
  const db = testPool();
  beforeEach(() => resumeIfPaused(db));
  afterAll(async () => { await resumeIfPaused(db); await db.end(); });
  const status = async (id: string) => (await getClaim(db, id))!.status;
  const inbox = async (person: string, template: string) => (await db.query("SELECT 1 FROM notifications WHERE person_id = $1 AND template = $2", [person, template])).rows.length;
  const balances = (claimId: string) => sourceBalances(db, "claim", claimId);

  /** An advance paid on day 0 (`t0`) whose bill is overdue; the dates of its day 30 and day 45. */
  async function overdueAdvance(amountRupees = 2000) {
    const a = await paidAdvance(db, { amountRupees });
    const due = (await db.query<{ bill_due_at: Date }>("SELECT bill_due_at FROM claims WHERE id = $1", [a.claim.id])).rows[0]!.bill_due_at;
    await runBillClocks(db, due, k);
    expect(await status(a.claim.id)).toBe("bill_overdue");
    return { ...a, day30: addIstDays(a.t0, 30), day45: addIstDays(a.t0, 45), day46: addIstDays(a.t0, 46) };
  }
  const approverOf = async (claimId: string) =>
    (await db.query<{ actor_person_id: string }>("SELECT actor_person_id FROM claim_events WHERE claim_id = $1 AND to_status = 'approved'", [claimId])).rows[0]!.actor_person_id;

  /** A new claim for the same student, approved and funded (READY TO PAY): returns what was set aside to pay. */
  async function fundNext(student: string, amountRupees: number) {
    await addToPool(db, rupees(amountRupees));
    const claim = await approvedClaim(db, { amountRupees, student });
    await db.query("UPDATE claims SET status = 'cancelled' WHERE status = 'waiting_for_funds'"); // left by other files, ahead in the queue
    expect(await withTransaction(db, (c) => fundApprovedClaim(c, { claimId: claim.id, actor: { kind: "system" } }, new Date(), k))).toBe("ready_to_pay");
    return { claim, reserved: (await balances(claim.id)).reserved ?? 0 };
  }
  const deduction = async (claimId: string) =>
    (await db.query<{ id: string; status: string; amount_paise: string }>("SELECT id, status, amount_paise FROM student_deductions WHERE claim_id = $1", [claimId])).rows[0]!;

  it("day 30 asks the approver to message the student, day 45 alerts the sponsors; nothing is decided before day 45", async () => {
    const a = await overdueAdvance();
    const approver = await approverOf(a.claim.id);
    const sponsor = await makeStaff(db, "sponsor");
    const only = { claimIds: [a.claim.id] };

    await runRecoveryClocks(db, addIstDays(a.t0, 29), k, only);
    expect(await inbox(approver, "recovery.ask_student")).toBe(0);
    await runRecoveryClocks(db, a.day30, k, only);
    await runRecoveryClocks(db, a.day30, k, only);
    expect(await inbox(approver, "recovery.ask_student")).toBe(1);
    expect(await inbox(sponsor, "recovery.unaccounted")).toBe(0);

    // The approver messages the student, and notes what came of it in the timeline.
    await expect(noteFollowUp(db, { claimId: a.claim.id, by: { personId: approver, role: "approver" } }, a.day30, k)).rejects.toMatchObject({ code: "invalid" });
    await noteFollowUp(db, { claimId: a.claim.id, by: { personId: approver, role: "approver" }, message: "Please upload the laptop bill this week." }, a.day30, k);
    await noteFollowUp(db, { claimId: a.claim.id, by: { personId: approver, role: "approver" }, outcome: "Student says the shop has not given the bill yet." }, a.day30, k);
    expect(await inbox(a.s.personId, "recovery.message")).toBe(1);
    const notes = (await claimNotes(db, a.claim.id)).map((e) => e.text);
    expect(notes).toEqual(expect.arrayContaining([expect.stringMatching(/^day 30/), "message to the student: Please upload the laptop bill this week.", "outcome: Student says the shop has not given the bill yet."]));
    await expect(decideUnaccounted(db, { claimId: a.claim.id, sponsorPersonId: sponsor, method: "return" }, a.day30, k)).rejects.toMatchObject({ code: "too_early" });

    await runRecoveryClocks(db, a.day45, k, only);
    await runRecoveryClocks(db, a.day45, k, only);
    const alert = await db.query<{ vars: { amount: string } }>("SELECT vars FROM notifications WHERE person_id = $1 AND template = 'recovery.unaccounted'", [sponsor]);
    expect(alert.rows).toEqual([{ vars: { claim: a.claim.ref, amount: "2,000" } }]);
    expect((await listUnaccounted(db, a.day45, 5000)).find((u) => u.claimId === a.claim.id)).toMatchObject({ amountPaise: a.due, kind: "bill", canDeduct: true, writeOffPending: false });
    expect((await listUnaccounted(db, addIstDays(a.t0, 44), 5000)).find((u) => u.claimId === a.claim.id)).toBeUndefined();

    // A claim nobody approved by hand: every approver is asked. A student who uploads the bill is no longer chased.
    const b = await overdueAdvance();
    await db.query("UPDATE claims SET bill_due_at = $2 WHERE id = $1", [b.claim.id, addIstDays(b.t0, 40)]); // as if extended
    expect(await unaccountedOf(db, b.claim.id, b.day30)).toBeNull();
    expect(await unaccountedOf(db, b.claim.id, b.day45)).toMatchObject({ amountPaise: b.due });
  });

  it("the student returns it: RETURNED once confirmed returns cover all of it, at any time", async () => {
    const sponsor = await makeStaff(db, "sponsor");
    const a = await overdueAdvance();
    expect(await decideUnaccounted(db, { claimId: a.claim.id, sponsorPersonId: sponsor, method: "return" }, a.day46, k)).toEqual({ amountPaise: a.due, status: "bill_overdue" });
    expect(await inbox(a.s.personId, "recovery.return_requested")).toBe(1);
    const give = async (paise: number) => {
      const r = await recordStudentReturn(db, { studentPersonId: a.s.personId, claimId: a.claim.id, amountPaise: paise, mode: "upi", utr: utr(), paidOn: istDate(a.day46), reason: "money not spent" }, a.day46, k);
      await confirmStudentReturn(db, { id: r.id, confirmedBy: sponsor }, a.day46, k);
    };
    await give(50_000);
    expect(await status(a.claim.id)).toBe("bill_overdue");
    expect((await unaccountedOf(db, a.claim.id, a.day46))!.amountPaise).toBe(a.due - 50_000);
    await give(a.due - 50_000);
    expect(await status(a.claim.id)).toBe("returned");
  });

  it("deducted from the next payment (ADJUSTED): taken when money is set aside, owed again if that claim is not paid; never for a student who has left", async () => {
    const sponsor = await makeStaff(db, "sponsor");
    const a = await overdueAdvance(2000);
    expect(await decideUnaccounted(db, { claimId: a.claim.id, sponsorPersonId: sponsor, method: "deduct" }, a.day46, k)).toEqual({ amountPaise: 200_000, status: "adjusted" });
    expect(await status(a.claim.id)).toBe("adjusted");
    expect(await inbox(a.s.personId, "recovery.deducted")).toBe(1);
    expect(await balances(a.claim.id)).toMatchObject({ student_receivable: 200_000 });
    expect((await balances(a.claim.id)).paid_to_students ?? 0).toBe(0);

    // The next claim, Rs 3,000: Rs 2,000 comes off, Rs 1,000 is set aside to pay.
    const next = await fundNext(a.s.personId, 3000);
    expect(next.reserved).toBe(100_000);
    expect((await deduction(a.claim.id)).status).toBe("applied");
    expect(await inbox(a.s.personId, "deduction.taken")).toBe(1);
    expect(await balances(next.claim.id)).toMatchObject({ reserved: 100_000, paid_to_students: 200_000 });

    // Not paid after all: the deduction is owed again, and taken from the claim that is.
    await moveClaim(db, { claimId: next.claim.id, to: "cancelled", actor: { kind: "system" } }, new Date(), k);
    expect((await deduction(a.claim.id)).status).toBe("open");
    expect((await balances(next.claim.id)).paid_to_students ?? 0).toBe(0);
    // A smaller claim: all but Rs 1 is taken; the rest stays owed.
    const small = await fundNext(a.s.personId, 1500);
    expect(small.reserved).toBe(100);
    expect((await deduction(a.claim.id)).status).toBe("open");
    const [payer, checker] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")];
    const { paymentId } = await recordPayment(db, { claimId: small.claim.id, paidBy: payer, utr: utr(), mode: "imps", paidOn: istDate(new Date()), amountPaise: 100, fromAccount: "Trust SB" }, {}, new Date(), { scanner }, k);
    await confirmPayment(db, { paymentId, confirmedBy: checker }, new Date(), k);
    expect(await balances(small.claim.id)).toMatchObject({ paid_to_students: 150_000 });
    const third = await fundNext(a.s.personId, 1000);
    expect(third.reserved).toBe(100_000 - (200_000 - 149_900));
    expect((await deduction(a.claim.id)).status).toBe("applied");
    await expect(db.query("UPDATE deduction_takings SET amount_paise = 1 WHERE claim_id = $1", [third.claim.id])).rejects.toThrow(/kept as made/);

    // A graduated student can only return it or have it written off.
    const g = await overdueAdvance();
    await db.query("UPDATE students SET status = 'graduated' WHERE person_id = $1", [g.s.personId]);
    await expect(decideUnaccounted(db, { claimId: g.claim.id, sponsorPersonId: sponsor, method: "deduct" }, g.day46, k)).rejects.toMatchObject({ code: "has_left" });
    expect((await listUnaccounted(db, g.day46, 5000)).find((u) => u.claimId === g.claim.id)).toMatchObject({ canDeduct: false });
    expect((await decideUnaccounted(db, { claimId: g.claim.id, sponsorPersonId: sponsor, method: "return" }, g.day46, k)).status).toBe("bill_overdue");
  });

  it("a write-off needs a reason and two persons; it is booked as an expense under WO- and the student never auto-approves again", async () => {
    const [first, second] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")];
    const a = await overdueAdvance(1200);
    await expect(requestWriteOff(db, { claimId: a.claim.id, sponsorPersonId: first, reason: "" }, a.day46, k)).rejects.toMatchObject({ code: "invalid" });
    await expect(requestWriteOff(db, { claimId: a.claim.id, sponsorPersonId: first, reason: "student cannot be reached" }, addIstDays(a.t0, 40), k)).rejects.toMatchObject({ code: "too_early" });
    const { pendingId, amountPaise } = await requestWriteOff(db, { claimId: a.claim.id, sponsorPersonId: first, reason: "student cannot be reached" }, a.day46, k);
    expect(amountPaise).toBe(120_000);
    expect(await status(a.claim.id)).toBe("bill_overdue"); // nothing happens on one person's word
    expect((await listUnaccounted(db, a.day46, 5000)).find((u) => u.claimId === a.claim.id)).toMatchObject({ writeOffPending: true });
    await expect(approvePending(db, { id: pendingId, approvedBy: first }, {}, a.day46, k)).rejects.toMatchObject({ code: "same_person" });
    expect(await approvePending(db, { id: pendingId, approvedBy: second }, {}, a.day46, k)).toEqual({ kind: "write_off" });

    expect(await status(a.claim.id)).toBe("written_off");
    const wo = (await db.query("SELECT ref, amount_paise, requested_by, approved_by FROM write_offs WHERE claim_id = $1", [a.claim.id])).rows[0];
    expect(wo).toMatchObject({ amount_paise: "120000", requested_by: first, approved_by: second });
    expect(wo.ref).toMatch(/^WO-/);
    expect(await balances(a.claim.id)).toMatchObject({ write_off_expense: 120_000 });
    expect((await balances(a.claim.id)).paid_to_students ?? 0).toBe(0);
    expect(await inbox(a.s.personId, "recovery.written_off")).toBe(1);
    await expect(db.query("UPDATE write_offs SET reason = 'x' WHERE claim_id = $1", [a.claim.id])).rejects.toThrow(/kept as made/);

    // Flagged: even a small reimbursement with its bill now waits for a person.
    expect(await isStudentFlagged(db, a.s.personId)).toBe(true);
    const cat = await categoryWith(db, { minRupees: 500, typicalRupees: 1500, maxRupees: 500_000 });
    const view = await readyReimbursement(db, a.s.personId, cat, 100);
    const submitted = await submitDraft(db, { claimId: view.claim.id, studentPersonId: a.s.personId, declarationVersion: CURRENT_DECLARATION, accepted: true }, new Date(), k);
    expect(submitted.status).toBe("flagged");
  });

  it("a course whose completion proof is overdue: the part already paid is unaccounted, counted from 15 days before the proof was due", async () => {
    const r = await readyClaim(db, { amountRupees: 10_000, kind: "course" });
    const proofDueAt = addIstDays(new Date(), 3);
    await db.query("UPDATE claims SET first_part_pct = 60, proof_due_at = $2 WHERE id = $1", [r.claim.id, proofDueAt]);
    const [payer, checker] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")];
    const { paymentId } = await recordPayment(db, { claimId: r.claim.id, paidBy: payer, utr: utr(), mode: "imps", paidOn: istDate(new Date()), amountPaise: r.due, fromAccount: "Trust SB" }, {}, new Date(), { scanner }, k);
    await confirmPayment(db, { paymentId, confirmedBy: checker }, new Date(), k);
    await runProofClocks(db, proofDueAt, k);
    expect(await status(r.claim.id)).toBe("proof_overdue");
    expect(await unaccountedOf(db, r.claim.id, proofDueAt)).toMatchObject({
      kind: "proof", amountPaise: 600_000, askApproverAt: addIstDays(proofDueAt, 15), alertSponsorsAt: addIstDays(proofDueAt, 30),
    });
  });
});
