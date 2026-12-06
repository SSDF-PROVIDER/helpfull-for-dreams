import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { checkBill, decideRecovery, extendBill } from "../bill-checks";
import { runBillClocks, uploadBill } from "../bills";
import { getCategoryVersion } from "../categories";
import { claimBlocks } from "../claim-checks";
import { attachDocument, saveDraft, submitDraft } from "../claim-form";
import { getClaim } from "../claims";
import { CURRENT_DECLARATION } from "../declaration";
import { confirmStudentReturn, recordStudentReturn } from "../student-returns";
import { addIstDays, istDate } from "../time";
import { paidAdvance, submittedBill } from "./bills-helper";
import { draftInput } from "./claim-flow-helper";
import { jpeg, png } from "./files";
import { hasDb, k, testPool } from "./helpers";
import { resumeIfPaused, scanner, utr } from "./payments-helper";
import { makeStaff } from "./students-helper";

describe.skipIf(!hasDb)("bill verification and the one extension (#72)", () => {
  const db = testPool();
  beforeEach(() => resumeIfPaused(db));
  afterAll(async () => { await resumeIfPaused(db); await db.end(); });
  const status = async (id: string) => (await getClaim(db, id))!.status;
  const approver = async () => ({ personId: await makeStaff(db, "approver"), role: "approver" as const });
  const blocks = async (student: string, at = new Date()) => (await claimBlocks(db, student, {}, at)).map((b) => b.code);
  const inbox = async (student: string, template: string) => (await db.query("SELECT 1 FROM notifications WHERE person_id = $1 AND template = $2", [student, template])).rows.length;

  it("a bill that matches settles the claim; a mismatch sends it back and re-blocks at once, until the right bill is checked", async () => {
    const ok = await submittedBill(db);
    expect(await checkBill(db, { claimId: ok.claim.id, checker: await approver(), billPaise: ok.due }, new Date(), k)).toEqual({ outcome: "match", differencePaise: 0 });
    expect(await status(ok.claim.id)).toBe("settled");
    await expect(checkBill(db, { claimId: ok.claim.id, checker: await approver(), billPaise: ok.due }, new Date(), k)).rejects.toMatchObject({ code: "not_submitted" });

    // Uploaded on day 3, long before the deadline: a mismatch blocks now, not on day 15.
    const bad = await submittedBill(db);
    expect(await blocks(bad.s.personId)).toEqual([]);
    await expect(checkBill(db, { claimId: bad.claim.id, checker: await approver(), mismatch: true, note: "" }, new Date(), k)).rejects.toMatchObject({ code: "invalid" });
    const now = new Date();
    await checkBill(db, { claimId: bad.claim.id, checker: await approver(), mismatch: true, note: "this is a hostel receipt, not the laptop bill" }, now, k);
    expect(await status(bad.claim.id)).toBe("bill_overdue");
    expect(await blocks(bad.s.personId, now)).toEqual(["bill_overdue"]);
    expect(await inbox(bad.s.personId, "bill.mismatch")).toBe(1);
    await uploadBill(db, { studentPersonId: bad.s.personId, claimId: bad.claim.id, file: jpeg("right bill") }, {}, now, { scanner }, k);
    expect(await blocks(bad.s.personId, now)).toEqual([]);
    await checkBill(db, { claimId: bad.claim.id, checker: await approver(), billPaise: bad.due }, new Date(now.getTime() + 1000), k);
    expect(await status(bad.claim.id)).toBe("settled");
    const checks = await db.query("SELECT outcome FROM bill_checks WHERE claim_id = $1 ORDER BY checked_at", [bad.claim.id]);
    expect(checks.rows.map((r) => r.outcome)).toEqual(["mismatch", "match"]);
    await expect(db.query("UPDATE bill_checks SET note = 'x' WHERE claim_id = $1", [bad.claim.id])).rejects.toThrow(/kept as made/);
  });

  it("spent less: a sponsor has the student return it (RETURNED once confirmed) or deducts it from the next payment (ADJUSTED)", async () => {
    const sponsor = await makeStaff(db, "sponsor");
    const a = await submittedBill(db, { amountRupees: 2000 });
    expect(await checkBill(db, { claimId: a.claim.id, checker: await approver(), billPaise: a.due - 50_000 }, new Date(), k)).toEqual({ outcome: "spent_less", differencePaise: 50_000 });
    expect(await status(a.claim.id)).toBe("bill_verified");
    await decideRecovery(db, { claimId: a.claim.id, sponsorPersonId: sponsor, method: "return" }, new Date(), k);
    await expect(decideRecovery(db, { claimId: a.claim.id, sponsorPersonId: sponsor, method: "deduct" }, new Date(), k)).rejects.toMatchObject({ code: "already_decided" });
    expect(await inbox(a.s.personId, "bill.return_requested")).toBe(1);
    const ret = await recordStudentReturn(db, { studentPersonId: a.s.personId, claimId: a.claim.id, amountPaise: 50_000, mode: "upi", utr: utr(), paidOn: istDate(new Date()), reason: "unused money from the advance" }, new Date(), k);
    expect(await status(a.claim.id)).toBe("bill_verified"); // not until the money is confirmed
    await confirmStudentReturn(db, { id: ret.id, confirmedBy: sponsor }, new Date(), k);
    expect(await status(a.claim.id)).toBe("returned");

    const b = await submittedBill(db, { amountRupees: 1800 });
    await checkBill(db, { claimId: b.claim.id, checker: await approver(), billPaise: b.due - 30_000 }, new Date(), k);
    expect(await decideRecovery(db, { claimId: b.claim.id, sponsorPersonId: sponsor, method: "deduct" }, new Date(), k)).toEqual({ amountPaise: 30_000 });
    expect(await status(b.claim.id)).toBe("adjusted");
    const owed = await db.query("SELECT amount_paise, status FROM student_deductions WHERE claim_id = $1", [b.claim.id]);
    expect(owed.rows).toEqual([{ amount_paise: "30000", status: "open" }]);
    await expect(db.query("UPDATE student_deductions SET amount_paise = 1 WHERE claim_id = $1", [b.claim.id])).rejects.toThrow(/never changed/);

    const matched = await submittedBill(db);
    await checkBill(db, { claimId: matched.claim.id, checker: await approver(), billPaise: matched.due }, new Date(), k);
    await expect(decideRecovery(db, { claimId: matched.claim.id, sponsorPersonId: sponsor, method: "deduct" }, new Date(), k)).rejects.toMatchObject({ code: "not_spent_less" });
  });

  it("spent more: settled, and the student may file one reimbursement for the difference, no more than the difference", async () => {
    const a = await submittedBill(db, { amountRupees: 1500 });
    expect(await checkBill(db, { claimId: a.claim.id, checker: await approver(), billPaise: a.due + 40_000 }, new Date(), k)).toEqual({ outcome: "spent_more", differencePaise: 40_000 });
    expect(await status(a.claim.id)).toBe("settled");
    const categoryId = (await getCategoryVersion(db, a.claim.categoryVersionId))!.categoryId;
    const student = a.s.personId;

    await expect(saveDraft(db, { studentPersonId: student, categoryId, claimType: "advance", linkedClaimId: a.claim.id, ...draftInput("advance", 400) }, new Date(), k)).rejects.toMatchObject({ code: "incomplete" });
    const other = await paidAdvance(db);
    await expect(saveDraft(db, { studentPersonId: student, categoryId, claimType: "reimbursement", linkedClaimId: other.claim.id, ...draftInput("reimbursement", 400) }, new Date(), k)).rejects.toMatchObject({ code: "not_found" });

    const view = await saveDraft(db, { studentPersonId: student, categoryId, claimType: "reimbursement", linkedClaimId: a.claim.id, ...draftInput("reimbursement", 500) }, new Date(), k);
    await attachDocument(db, { studentPersonId: student, claimId: view.claim.id, file: png() }, {}, new Date(), { scanner }, k);
    await expect(saveDraft(db, { studentPersonId: student, categoryId, claimType: "reimbursement", linkedClaimId: a.claim.id, ...draftInput("reimbursement", 100) }, new Date(), k)).rejects.toMatchObject({ code: "incomplete" });
    const submit = () => submitDraft(db, { claimId: view.claim.id, studentPersonId: student, declarationVersion: CURRENT_DECLARATION, accepted: true }, new Date(), k);
    await expect(submit()).rejects.toMatchObject({ code: "incomplete", message: expect.stringMatching(/at most/) }); // Rs 500 asked, Rs 400 over
    await saveDraft(db, { studentPersonId: student, claimId: view.claim.id, amountPaise: 40_000 }, new Date(), k);
    expect((await submit()).status).not.toBe("draft");
  });

  it("one extension, with a reason: an overdue bill blocks nothing until the new date, and a second extension is refused", async () => {
    const { s, claim } = await paidAdvance(db);
    const due = (await db.query<{ bill_due_at: Date }>("SELECT bill_due_at FROM claims WHERE id = $1", [claim.id])).rows[0]!.bill_due_at;
    await runBillClocks(db, due, k);
    expect(await status(claim.id)).toBe("bill_overdue");
    const day16 = new Date(due.getTime() + 3_600_000); // the first hour of the day after the last day (rules may differ per run)
    expect(await blocks(s.personId, day16)).toEqual(["bill_overdue"]);

    await expect(extendBill(db, { claimId: claim.id, by: await approver(), reason: "" }, day16, k)).rejects.toMatchObject({ code: "invalid" });
    const { dueAt } = await extendBill(db, { claimId: claim.id, by: await approver(), reason: "the shop sends the bill by post" }, day16, k);
    expect(dueAt).toEqual(addIstDays(day16, 8)); // 7 more days counted from today, since the deadline had passed
    await expect(extendBill(db, { claimId: claim.id, by: await approver(), reason: "and again" }, day16, k)).rejects.toMatchObject({ code: "already_extended" });
    expect(await blocks(s.personId, day16)).toEqual([]);
    expect(await status(claim.id)).toBe("bill_overdue");
    expect(await inbox(s.personId, "bill.extended")).toBe(1);

    // The extension runs out: blocked again, and told again.
    const before = await inbox(s.personId, "claims.blocked");
    expect(await blocks(s.personId, new Date(dueAt.getTime() - 1))).toEqual([]);
    expect(await blocks(s.personId, dueAt)).toEqual(["bill_overdue"]);
    await runBillClocks(db, dueAt, k);
    await runBillClocks(db, dueAt, k);
    expect(await inbox(s.personId, "claims.blocked")).toBe(before + 1);

    // An extension given before the deadline adds the days to it.
    const early = await paidAdvance(db);
    const due2 = (await db.query<{ bill_due_at: Date }>("SELECT bill_due_at FROM claims WHERE id = $1", [early.claim.id])).rows[0]!.bill_due_at;
    expect((await extendBill(db, { claimId: early.claim.id, by: await approver(), reason: "exams this week" }, new Date(), k)).dueAt).toEqual(addIstDays(due2, 7));
  });
});
