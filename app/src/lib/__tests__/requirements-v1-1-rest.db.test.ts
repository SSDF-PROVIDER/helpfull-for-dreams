import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { checkBankDetails, submitBankDetails } from "../bank";
import { authorize } from "../permissions";
import { getDraftView, missingForSubmit, saveDraft, submitDraft } from "../claim-form";
import { cancelClaim, createDraft, getClaim, moveClaim, submitClaim } from "../claims";
import type { Actor } from "../claims";
import { REFLECTION_KEYS, reviewProof, submitReflection } from "../course-proof";
import { CURRENT_DECLARATION } from "../declaration";
import { fundApprovedClaim } from "../funds";
import { changeInstalmentDate, fundShares, instalmentProblems, planOf, shareOfTotalCost } from "../instalments";
import { decideLaterSupport, laterSupportForClaim, laterSupportTotals, proposeLaterSupport } from "../later-support";
import { poolSummary, sourceBalances } from "../ledger";
import { rupees } from "../money";
import { confirmPayment, readyToPay, recordPayment } from "../payments";
import { destroyPersonData } from "../personal-data";
import { proposeStaff } from "../staff-admin";
import { addIstDays, istDate } from "../time";
import { withTransaction } from "../tx";
import { listSupportRequests, markSupportRequest, requestSupport } from "../wellbeing";
import { COURSE_TYPES, categoryWith, courseEnd, draftInput } from "./claim-flow-helper";
import { approvedClaim } from "./claims-helper";
import { jpeg } from "./files";
import { hasDb, k, testPool } from "./helpers";
import { addToPool } from "./money-helper";
import { resumeIfPaused, scanner, utr } from "./payments-helper";
import { Capture, makeStaff, makeStudent } from "./students-helper";

/**
 * Requirements v1.1, the rest (2026-12-26): total cost and other funding (FR-05), the institute's payment dates and the
 * fund's share of each (FR-07, FR-08), possible later support (FR-09), well-being requests (section 7), and volunteers.
 */
describe.skipIf(!hasDb)("requirements v1.1: the rest", () => {
  const db = testPool();
  beforeEach(() => resumeIfPaused(db));
  afterAll(async () => { await resumeIfPaused(db); await db.end(); });
  const status = async (id: string) => (await getClaim(db, id))!.status;
  const day = (n: number) => addIstDays(new Date(), n);
  const date = (n: number) => istDate(day(n));
  const inbox = async (person: string, template: string) => (await db.query("SELECT 1 FROM notifications WHERE person_id = $1 AND template = $2", [person, template])).rows.length;

  /** A student whose bank details are verified, so they can be paid. */
  async function payableStudent(): Promise<string> {
    const s = await makeStudent(db);
    const checker = await makeStaff(db, "sponsor");
    await submitBankDetails(db, { studentPersonId: s.personId, holderName: "Priya Sharma", accountNumber: `2${String(Date.now()).slice(-10)}${Math.floor(Math.random() * 10)}`, ifsc: "SBIN0001234", proofFile: jpeg("passbook") }, {}, new Date(), { delivery: new Capture(), baseUrl: "https://ssdf.example", scanner }, k);
    const v = (await db.query<{ id: string }>("SELECT id FROM bank_account_versions WHERE student_person_id = $1 AND status = 'pending_check'", [s.personId])).rows[0]!.id;
    await checkBankDetails(db, { versionId: v, sponsorPersonId: checker, nameMatches: true }, new Date(), k);
    return s.personId;
  }
  async function pay(claimId: string, amountPaise: number, when: Date, paidBy?: string) {
    const [payer, checker] = [paidBy ?? await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")];
    const { paymentId } = await recordPayment(db, { claimId, paidBy: payer, utr: utr(), mode: "imps", paidOn: istDate(when), amountPaise, fromAccount: "Trust SB" }, {}, when, { scanner }, k);
    await confirmPayment(db, { paymentId, confirmedBy: checker }, when, k);
  }
  const approve = async (claimId: string) => {
    if ((await status(claimId)) !== "awaiting_approver") await moveClaim(db, { claimId, to: "awaiting_approver", actor: { kind: "system" } }, new Date(), k);
    const sponsor: Actor = { kind: "staff", personId: await makeStaff(db, "sponsor"), role: "sponsor" };
    await moveClaim(db, { claimId, to: "approved", actor: sponsor }, new Date(), k);
  };

  describe("institute dates and the fund's share (FR-05, FR-07, FR-08)", () => {
    it("checks a schedule and splits the share the same way over every date", () => {
      const course = [30_000, 40_000, 40_000, 40_000].map((r, i) => ({ dueOn: `2027-0${i + 1}-10`, amountPaise: rupees(r) }));
      expect(instalmentProblems(course)).toEqual([]);
      expect(instalmentProblems(course.slice(0, 1))[0]).toMatch(/2 to 12 dates/);
      expect(instalmentProblems([course[1]!, course[0]!])[0]).toMatch(/in order/);
      // The document's example: 60% of Rs 1,50,000 is Rs 90,000; the student pays the other Rs 60,000.
      expect(fundShares(rupees(90_000), course)).toEqual([18_000, 24_000, 24_000, 24_000].map(rupees));
      // Rounding never loses a paisa: the last part takes what is left.
      const odd = fundShares(100_001, course);
      expect(odd.reduce((s, x) => s + x, 0)).toBe(100_001);
    });

    it("a Rs 1,50,000 course on 4 institute dates: 60% sets aside Rs 90,000, each part is paid from 7 days before its date, the last after the reflection", async () => {
      const student = await payableStudent();
      const category = await categoryWith(db, { maxRupees: 150_000, typicalRupees: 60_000, claimTypes: COURSE_TYPES });
      const schedule = [[40, 30_000], [70, 40_000], [100, 40_000], [130, 40_000]].map(([d, r]) => ({ dueOn: date(d!), amountPaise: rupees(r!) }));
      // Only a course keeps institute dates; their sum is the total cost (whatever was typed).
      const draft = await saveDraft(db, { studentPersonId: student, categoryId: category, claimType: "staged", amountPaise: rupees(90_000), purpose: "Advanced VLSI course", courseEndDate: courseEnd(150),
        instalments: schedule, totalCostPaise: rupees(1), otherFundingPaise: rupees(70_000), otherFundingNote: "Family" }, new Date(), k);
      const id = draft.claim.id;
      expect(draft.details.totalCostPaise).toBe(rupees(150_000));
      // FR-05: the amount asked can be at most the shortfall (total less the other money).
      expect(await missingForSubmit(db, await getDraftView(db, id, student))).toEqual(["an amount of at most ₹80,000: the total cost less the other money"]);
      await expect(saveDraft(db, { studentPersonId: student, claimId: id, otherFundingPaise: rupees(150_000) }, new Date(), k)).rejects.toMatchObject({ code: "incomplete" });
      await saveDraft(db, { studentPersonId: student, claimId: id, otherFundingPaise: rupees(60_000) }, new Date(), k);
      await submitDraft(db, { claimId: id, studentPersonId: student, declarationVersion: CURRENT_DECLARATION, accepted: true }, new Date(), k);
      expect(await shareOfTotalCost(db, id, 60)).toBe(rupees(90_000)); // "60:40"

      await approve(id);
      await addToPool(db, rupees(90_000));
      await db.query("UPDATE claims SET status = 'cancelled' WHERE status = 'waiting_for_funds'"); // anything other test files left waiting
      const before = (await poolSummary(db)).availablePaise;
      expect(await withTransaction(db, (c) => fundApprovedClaim(c, { claimId: id, actor: { kind: "system" } }, new Date(), k))).toBe("ready_to_pay");
      // The acceptance test: the whole Rs 90,000 is set aside at once (it is a promise), not part by part.
      expect((await sourceBalances(db, "claim", id)).reserved).toBe(rupees(90_000));
      expect(before - (await poolSummary(db)).availablePaise).toBe(rupees(90_000));
      const plan = (await planOf(db, id))!;
      expect(plan.sharePct).toBe(60);
      expect(plan.parts.map((x) => [x.fundPaise, x.institutePaise - x.fundPaise])).toEqual([[18_000, 12_000], [24_000, 16_000], [24_000, 16_000], [24_000, 16_000]].map(([a, b]) => [rupees(a!), rupees(b!)]));

      // Not before 7 days ahead of the institute's date; the Pay list holds it and says when.
      await expect(recordPayment(db, { claimId: id, paidBy: await makeStaff(db, "sponsor"), utr: utr(), mode: "imps", paidOn: date(0), amountPaise: rupees(18_000), fromAccount: "Trust SB" }, {}, new Date(), { scanner }, k))
        .rejects.toMatchObject({ code: "not_due_yet" });
      const listed = (await readyToPay(db, await makeStaff(db, "sponsor"))).find((r) => r.claimId === id)!;
      expect(listed).toMatchObject({ amountPaise: rupees(18_000), trancheNo: 1, holdCode: "not_due_yet", plan: { count: 4, dueOn: date(40) } });

      // Part 1 (paid by a volunteer, confirmed by a sponsor): the next part is set aside already, so it is ready again at once.
      const volunteer = await makeStaff(db, "volunteer");
      await pay(id, rupees(18_000), day(34), volunteer);
      expect(await status(id)).toBe("ready_to_pay");
      expect((await sourceBalances(db, "claim", id)).reserved).toBe(rupees(72_000));
      // Part of it is paid, so the student can no longer cancel it (it is READY TO PAY again, but being paid).
      await expect(cancelClaim(db, { claimId: id, studentPersonId: student }, day(34), k)).rejects.toThrow(/part of it has been paid/);
      expect((await db.query("SELECT actor_role FROM claim_events WHERE claim_id = $1 AND to_status = 'paid_unconfirmed'", [id])).rows[0]).toEqual({ actor_role: "volunteer" });

      // FR-07: the institute moves date 2; a sponsor records it, with the reason. Never out of order, never a paid part.
      const sponsor = await makeStaff(db, "sponsor");
      await expect(changeInstalmentDate(db, { claimId: id, partNo: 2, dueOn: date(120), reason: "moved", changedBy: sponsor }, new Date(), k)).rejects.toMatchObject({ code: "invalid" });
      await expect(changeInstalmentDate(db, { claimId: id, partNo: 1, dueOn: date(45), reason: "moved", changedBy: sponsor }, new Date(), k)).rejects.toMatchObject({ code: "not_allowed" });
      await changeInstalmentDate(db, { claimId: id, partNo: 2, dueOn: date(80), reason: "The institute moved the second term", changedBy: sponsor }, new Date(), k);
      expect((await planOf(db, id))!.parts[1]).toMatchObject({ dueOn: date(80), sentDueOn: date(70) });
      await expect(pay(id, rupees(24_000), day(70))).rejects.toMatchObject({ code: "not_due_yet" }); // the new date counts
      await pay(id, rupees(24_000), day(75));
      await pay(id, rupees(24_000), day(95));
      // The part before the last is paid: the last one waits for the completion certificate or the reflection.
      expect(await status(id)).toBe("awaiting_completion_proof");
      const answers = Object.fromEntries(REFLECTION_KEYS.map((key) => [key, `About ${key}: I built a small chip block and the timing failed twice.`]));
      await submitReflection(db, { studentPersonId: student, claimId: id, answers }, day(96), k);
      expect(await reviewProof(db, { claimId: id, sponsorPersonId: sponsor, verified: true }, day(96), k)).toEqual({ status: "ready_to_pay" });
      // Nothing new was set aside for it: the last part was in the Rs 90,000 from the start.
      expect((await sourceBalances(db, "claim", id)).reserved).toBe(rupees(24_000));
      expect((await db.query("SELECT count(*)::int AS n FROM ledger_transactions WHERE kind = 'reserve' AND source_id = $1", [id])).rows[0]).toEqual({ n: 1 });
      await pay(id, rupees(24_000), day(125));
      expect(await status(id)).toBe("settled");
      expect((await sourceBalances(db, "claim", id)).reserved ?? 0).toBe(0);
      expect((await db.query("SELECT tranche_no, amount_paise FROM payments WHERE claim_id = $1 ORDER BY tranche_no", [id])).rows.map((r) => [r.tranche_no, Number(r.amount_paise)]))
        .toEqual([[1, 18_000], [2, 24_000], [3, 24_000], [4, 24_000]].map(([n, r]) => [n, rupees(r!)]));
      await expect(db.query("UPDATE instalment_date_changes SET reason = 'x' WHERE claim_id = $1", [id])).rejects.toThrow(/never changed/);
    });

    it("a course closed after its proof never came gives back only what was still set aside", async () => {
      const student = await payableStudent();
      const category = await categoryWith(db, { maxRupees: 10_000, claimTypes: COURSE_TYPES });
      const draft = await saveDraft(db, { studentPersonId: student, categoryId: category, claimType: "staged", amountPaise: rupees(1_000), purpose: "Short course", courseEndDate: courseEnd(150),
        instalments: [{ dueOn: date(140), amountPaise: rupees(600) }, { dueOn: date(170), amountPaise: rupees(400) }] }, new Date(), k);
      const id = draft.claim.id;
      await submitDraft(db, { claimId: id, studentPersonId: student, declarationVersion: CURRENT_DECLARATION, accepted: true }, new Date(), k);
      await approve(id);
      await addToPool(db, rupees(1_000));
      await db.query("UPDATE claims SET status = 'cancelled' WHERE status = 'waiting_for_funds'");
      await withTransaction(db, (c) => fundApprovedClaim(c, { claimId: id, actor: { kind: "system" } }, new Date(), k));
      await pay(id, rupees(600), day(135));
      expect(await status(id)).toBe("awaiting_completion_proof");
      const free = (await poolSummary(db)).availablePaise;
      await moveClaim(db, { claimId: id, to: "proof_overdue", actor: { kind: "system" } }, day(200), k);
      await moveClaim(db, { claimId: id, to: "written_off", actor: { kind: "system" } }, day(200), k);
      expect((await sourceBalances(db, "claim", id)).reserved ?? 0).toBe(0);
      expect((await poolSummary(db)).availablePaise - free).toBe(rupees(400)); // the last part only; the paid part stays paid
    });

    it("a schedule is checked when saved, and kept only on a course", async () => {
      const student = (await makeStudent(db)).personId;
      const category = await categoryWith(db, { maxRupees: 50_000, claimTypes: COURSE_TYPES });
      await expect(saveDraft(db, { studentPersonId: student, categoryId: category, claimType: "staged", instalments: [{ dueOn: date(10), amountPaise: 100 }] }, new Date(), k))
        .rejects.toMatchObject({ code: "incomplete" });
      const advance = await saveDraft(db, { studentPersonId: student, categoryId: category, claimType: "advance", ...draftInput("advance", 500), instalments: [{ dueOn: date(10), amountPaise: 100 }, { dueOn: date(20), amountPaise: 100 }], totalCostPaise: rupees(900) }, new Date(), k);
      expect(advance.details).toMatchObject({ instalments: [], totalCostPaise: rupees(900) });
      expect(await planOf(db, advance.claim.id)).toBeNull();
    });
  });

  describe("possible later support (FR-09)", () => {
    it("is noted on an approved claim, is not a promise and holds no money, and once approved the student claims it once", async () => {
      const c = await approvedClaim(db, { amountRupees: 1000 });
      const [a, b] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")];
      const before = await poolSummary(db);
      const totals = await laterSupportTotals(db);
      const id = await proposeLaterSupport(db, { claimId: c.id, amountPaise: rupees(2_000), condition: "after the learning review at the end of the course", proposedBy: a }, new Date(), k);
      expect(await inbox(c.student, "later_support.proposed")).toBe(1);
      // Discretionary: the pool is exactly as it was; only the "possible later support" figure grows.
      expect(await poolSummary(db)).toEqual(before);
      expect((await laterSupportTotals(db)).proposedPaise - totals.proposedPaise).toBe(rupees(2_000));
      // Nothing to claim yet.
      const category = (await db.query<{ category_id: string }>("SELECT v.category_id FROM claims c JOIN category_versions v ON v.id = c.category_version_id WHERE c.id = $1", [c.id])).rows[0]!.category_id;
      await expect(saveDraft(db, { studentPersonId: c.student, categoryId: category, claimType: "advance", laterSupportId: id, ...draftInput("advance", 1500) }, new Date(), k)).rejects.toMatchObject({ code: "not_allowed" });

      await expect(decideLaterSupport(db, { id, decidedBy: a, decision: "approve" }, new Date(), k)).rejects.toMatchObject({ code: "same_person" });
      await expect(decideLaterSupport(db, { id, decidedBy: b, decision: "decline" }, new Date(), k)).rejects.toMatchObject({ code: "invalid" }); // a reason is needed
      await decideLaterSupport(db, { id, decidedBy: b, decision: "approve" }, new Date(), k);
      expect(await inbox(c.student, "later_support.approved")).toBe(1);
      await expect(decideLaterSupport(db, { id, decidedBy: b, decision: "decline", note: "changed my mind" }, new Date(), k)).rejects.toMatchObject({ code: "not_allowed" });
      await expect(db.query("UPDATE later_support SET amount_paise = 1 WHERE id = $1", [id])).rejects.toThrow(/decided once/);

      // The student claims it in its category, once, for no more than agreed. Its money is set aside only when that claim is approved.
      const other = await categoryWith(db, {});
      await expect(saveDraft(db, { studentPersonId: c.student, categoryId: other, claimType: "advance", laterSupportId: id, ...draftInput("advance", 1500) }, new Date(), k)).rejects.toMatchObject({ code: "not_allowed" });
      const draft = await saveDraft(db, { studentPersonId: c.student, categoryId: category, claimType: "advance", laterSupportId: id, ...draftInput("advance", 2_500) }, new Date(), k);
      await expect(saveDraft(db, { studentPersonId: c.student, categoryId: category, claimType: "advance", laterSupportId: id, ...draftInput("advance", 1500) }, new Date(), k)).rejects.toMatchObject({ code: "used" });
      await expect(submitDraft(db, { claimId: draft.claim.id, studentPersonId: c.student, declarationVersion: CURRENT_DECLARATION, accepted: true }, new Date(), k)).rejects.toThrow(/up to ₹2,000/);
      expect((await laterSupportForClaim(db, c.id))[0]).toMatchObject({ status: "approved", usedBy: { claimId: draft.claim.id } });
    });

    it("never on a health claim, and only once the fund approved the claim", async () => {
      const sponsor = await makeStaff(db, "sponsor");
      const health = await categoryWith(db, { health: true, claimTypes: ["reimbursement", "advance"] });
      const s = (await makeStudent(db)).personId;
      const c = await createDraft(db, { studentPersonId: s, categoryId: health, claimType: "advance", amountRequestedPaise: rupees(500) }, new Date(), k);
      await expect(proposeLaterSupport(db, { claimId: c.id, amountPaise: rupees(100), condition: "after the review", proposedBy: sponsor }, new Date(), k)).rejects.toThrow(/Medical help/);
      const d = await createDraft(db, { studentPersonId: s, categoryId: await categoryWith(db, {}), claimType: "advance", amountRequestedPaise: rupees(500) }, new Date(), k);
      await submitClaim(db, { claimId: d.id, studentPersonId: s }, new Date(), k);
      await expect(proposeLaterSupport(db, { claimId: d.id, amountPaise: rupees(100), condition: "after the review", proposedBy: sponsor }, new Date(), k)).rejects.toMatchObject({ code: "not_allowed" });
    });
  });

  describe("well-being (section 7)", () => {
    it("a student asks privately; only owners are told and can read it; it changes no claim; it is unreadable after erasure", async () => {
      const owner = await makeStaff(db, "owner", "sponsor");
      const sponsorOnly = await makeStaff(db, "sponsor");
      const s = (await makeStudent(db)).personId;
      const claim = await approvedClaim(db, { amountRupees: 300, student: s });
      const id = await requestSupport(db, { personId: s, message: "Exams and home are too much right now", contactBy: "phone" }, new Date(), k);
      expect(await status(claim.id)).toBe("approved"); // no automatic funding decision either way
      expect(await inbox(owner, "wellbeing.request")).toBe(1);
      expect(await inbox(sponsorOnly, "wellbeing.request")).toBe(0);
      const row = (await db.query<{ message_enc: string }>("SELECT message_enc FROM wellbeing_requests WHERE id = $1", [id])).rows[0]!;
      expect(row.message_enc).not.toContain("Exams");
      const audit = (await db.query<{ reason: string | null }>("SELECT reason FROM audit_events WHERE entity_id = $1", [id])).rows;
      expect(audit.every((r) => !r.reason?.includes("Exams"))).toBe(true);
      expect((await listSupportRequests(db, owner, k)).find((r) => r.id === id)).toMatchObject({ message: "Exams and home are too much right now", contactBy: "phone", status: "open" });
      expect(authorize(["sponsor"], "wellbeing.handle").allowed).toBe(false);
      expect(authorize(["approver"], "wellbeing.handle").allowed).toBe(false);
      expect(authorize(["owner"], "wellbeing.handle").allowed).toBe(true);

      await markSupportRequest(db, { id, ownerPersonId: owner, status: "contacted" }, new Date(), k);
      await markSupportRequest(db, { id, ownerPersonId: owner, status: "closed" }, new Date(), k);
      await expect(markSupportRequest(db, { id, ownerPersonId: owner, status: "contacted" }, new Date(), k)).rejects.toMatchObject({ code: "not_allowed" });
      await expect(db.query("UPDATE wellbeing_requests SET status = 'open', handled_at = NULL WHERE id = $1", [id])).rejects.toThrow(/only moves on/);
      await destroyPersonData(db, s);
      expect((await listSupportRequests(db, owner, k)).find((r) => r.id === id)).toMatchObject({ message: null, name: null });
    });

    it("at most 3 open requests at a time; the message may be empty", async () => {
      const s = (await makeStudent(db)).personId;
      for (let i = 0; i < 3; i++) await requestSupport(db, { personId: s, message: "", contactBy: "either" }, new Date(), k);
      await expect(requestSupport(db, { personId: s, message: "", contactBy: "either" }, new Date(), k)).rejects.toMatchObject({ code: "too_many" });
    });
  });

  describe("volunteers", () => {
    it("pay what is approved and record the proof, and nothing else: no claims, documents, amounts or confirmations", async () => {
      for (const action of ["payments.disburse", "audit.view"] as const) expect(authorize(["volunteer"], action).allowed).toBe(true);
      for (const action of ["money.record_pay_confirm", "claim.decide", "course.decide_and_verify_proof", "bill.verify", "student.view_identity", "student.view_proof_image", "rules.manage", "money.refund_writeoff_reconcile", "wellbeing.handle"] as const) {
        expect(authorize(["volunteer"], action).allowed).toBe(false);
      }
      // Owners invite them, like sponsors and admins.
      const owner = await makeStaff(db, "owner", "sponsor");
      const actionId = await proposeStaff(db, { proposedBy: owner, name: "Volunteer Test", email: `vol${Date.now()}@example.org`, role: "volunteer" }, new Date(), k);
      expect((await db.query("SELECT kind FROM two_person_actions WHERE id = $1", [actionId])).rows[0]).toEqual({ kind: "staff.create_volunteer" });
    });
  });
});
