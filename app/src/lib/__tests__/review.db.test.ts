import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { hasConflict, pauseApprover } from "../approvers";
import { attachDocument, saveDraft } from "../claim-form";
import { answerQuestion, postToThread } from "../messaging";
import { cancelClaim, getClaim } from "../claims";
import { FakeScanner } from "../virus-scan";
import { png } from "./files";
import { claimFlags, flagStudent } from "../fraud";
import { rupees } from "../money";
import { acceptPartial, approverDashboard, decideClaim, reviewClaim } from "../review";
import type { Decision } from "../review";
import { ruleSetVersion } from "../settings";
import { makeApprover } from "./approvers-helper";
import { makeStaff } from "./students-helper";
import { categoryWith, student, submittedClaim } from "./claim-flow-helper";
import { hasDb, k, testPool } from "./helpers";

describe.skipIf(!hasDb)("approver dashboard and claim review (#49)", () => {
  const db = testPool();
  afterAll(() => db.end());
  // Approvers other files left behind would share the round-robin: they are paused, so each test has only its own.
  beforeEach(() => db.query("UPDATE approvers SET status = 'paused', pause_reason = 'set aside by a test' WHERE status = 'active'"));
  const decide = (claimId: string, approverPersonId: string, decision: Decision, now = new Date()) => decideClaim(db, { claimId, personId: approverPersonId, roles: ["approver"], decision }, now, k);
  const assignee = async (id: string) => (await db.query<{ a: string | null }>("SELECT assigned_approver_id AS a FROM claims WHERE id = $1", [id])).rows[0]!.a;
  const inbox = async (person: string, template: string) => (await db.query<{ vars: Record<string, string> }>("SELECT vars FROM notifications WHERE person_id = $1 AND template = $2", [person, template])).rows;
  /** An advance above the category's Min: routed to an approver and assigned to the only active one. */
  const claimFor = async (rupeesAsked = 500, cat?: string) => submittedClaim(db, await student(db), cat ?? (await categoryWith(db)), "advance", rupeesAsked);
  // One category for the answer and part-approval tests: each new category makes two sponsors, and some tests here write to every sponsor.
  let answerCat: Promise<string> | undefined;
  const answerCategory = () => (answerCat ??= categoryWith(db));
  const threshold = async (claimId: string) => (await ruleSetVersion(db, (await getClaim(db, claimId))!.ruleVersion))!.values.two_approver_threshold_paise;

  it("approving within the limit and threshold approves and funds the claim, tells the student and ends the assignment", async () => {
    const ap = await makeApprover(db, { limitRupees: 5000 });
    const c = await claimFor(500);
    expect(await assignee(c.id)).toBe(ap);
    const r = await decide(c.id, ap, { kind: "approve" });
    expect(r).toMatchObject({ status: "approved", amountApprovedPaise: rupees(500) });
    expect(["ready_to_pay", "waiting_for_funds"]).toContain(r.funded);
    expect((await getClaim(db, c.id))!.status).toBe(r.funded);
    expect(await inbox(c.studentPersonId, "claim.approved")).toHaveLength(1);
    expect((await db.query("SELECT end_reason FROM claim_assignments WHERE claim_id = $1", [c.id])).rows).toEqual([{ end_reason: "decided" }]);
    await expect(decide(c.id, ap, { kind: "approve" })).rejects.toMatchObject({ code: "not_found" }); // no longer in their queue
  });

  it("only the approver it is assigned to may open or decide it", async () => {
    const ap = await makeApprover(db);
    const c = await claimFor();
    const other = await makeApprover(db);
    await expect(reviewClaim(db, { claimId: c.id, personId: other, roles: ["approver"] }, new Date(), {}, k)).rejects.toMatchObject({ code: "not_found", status: 404 });
    await expect(decide(c.id, other, { kind: "approve" })).rejects.toMatchObject({ code: "not_found" });
    expect((await getClaim(db, c.id))!.status).toBe("awaiting_approver");
    expect(await assignee(c.id)).toBe(ap);
  });

  it("the limit and today's cap are respected: approving past either is refused and changes nothing", async () => {
    const ap = await makeApprover(db, { limitRupees: 3000, capRupees: 1000 });
    const cat = await categoryWith(db);
    const a = await claimFor(600, cat), b = await claimFor(600, cat);
    await decide(a.id, ap, { kind: "approve" });
    await expect(decide(b.id, ap, { kind: "approve" })).rejects.toMatchObject({ code: "over_daily_cap", status: 403 });
    expect((await getClaim(db, b.id))!).toMatchObject({ status: "awaiting_approver", amountApprovedPaise: null });
    // A smaller part still fits under what is left of the cap.
    expect(await decide(b.id, ap, { kind: "approve_part", amountPaise: rupees(400), note: "only the books are covered" })).toMatchObject({ status: "partly_approved" });
    expect((await approverDashboard(db, ap)).approvedTodayPaise).toBe(rupees(1000));

    const big = await makeApprover(db, { limitRupees: 1000, capRupees: 50_000 });
    await db.query("UPDATE approvers SET status = 'paused', pause_reason = 'test' WHERE person_id = $1", [ap]);
    const over = await claimFor(1500, cat);
    expect(await assignee(over.id)).toBeNull(); // nobody's limit covers it: the assignment job sends it to the sponsors
    const fits = await claimFor(900, cat);
    expect(await assignee(fits.id)).toBe(big);
    await db.query("UPDATE approvers SET limit_paise = $2 WHERE person_id = $1", [big, rupees(800)]); // narrowed after it was assigned
    await expect(decide(fits.id, big, { kind: "approve" })).rejects.toMatchObject({ code: "over_limit", status: 403 });
  });

  it("an approved amount over the threshold waits for a second approver", async () => {
    const ap = await makeApprover(db, { limitRupees: 90_000, capRupees: 200_000 });
    const probe = await claimFor(500);
    const over = (await threshold(probe.id)) / 100 + 1000;
    const c = await claimFor(over);
    expect(await decide(c.id, ap, { kind: "approve" })).toEqual({ status: "awaiting_second_approval", amountApprovedPaise: rupees(over) });
    expect(await inbox(c.studentPersonId, "claim.approved")).toHaveLength(0);
  });

  it("part approval: less than asked, with a reason; the student is told and replies", async () => {
    const ap = await makeApprover(db);
    const c = await claimFor(800);
    await expect(decide(c.id, ap, { kind: "approve_part", amountPaise: rupees(800), note: "all of it" })).rejects.toMatchObject({ code: "invalid" });
    await expect(decide(c.id, ap, { kind: "approve_part", amountPaise: rupees(300), note: "" })).rejects.toMatchObject({ code: "invalid" });
    expect(await decide(c.id, ap, { kind: "approve_part", amountPaise: rupees(300), note: "the bus fare is not covered" })).toEqual({ status: "partly_approved", amountApprovedPaise: rupees(300) });
    expect((await inbox(c.studentPersonId, "claim.partly_approved"))[0]!.vars).toMatchObject({ amount: "Rs 300", asked: "Rs 800", reason: "the bus fare is not covered" });
  });

  it("rejection needs a reason from the list and an explanation, which the student sees", async () => {
    const ap = await makeApprover(db);
    const c = await claimFor();
    await expect(decide(c.id, ap, { kind: "reject", reason: "made_up" as never, note: "no" })).rejects.toMatchObject({ code: "invalid" });
    await expect(decide(c.id, ap, { kind: "reject", reason: "documents", note: " " })).rejects.toMatchObject({ code: "invalid" });
    expect(await decide(c.id, ap, { kind: "reject", reason: "documents", note: "The bill is unreadable" })).toMatchObject({ status: "rejected" });
    expect((await inbox(c.studentPersonId, "claim.rejected"))[0]!.vars.reason).toBe("Documents missing, unclear or not matching: The bill is unreadable");
    expect((await db.query("SELECT reason FROM claim_events WHERE claim_id = $1 AND to_status = 'rejected'", [c.id])).rows[0]!.reason).toContain("The bill is unreadable");
  });

  it("asking for information keeps the claim with the approver; the student's answer (and any new document) sends it back to them", async () => {
    const ap = await makeApprover(db);
    const c = await claimFor(500, await answerCategory());
    const student = { studentPersonId: c.studentPersonId, claimId: c.id };
    const say = (body: string) => postToThread(db, { claimId: c.id, from: { personId: c.studentPersonId, role: "student" }, body }, new Date(), k);
    await expect(answerQuestion(db, { ...student, body: "too early" }, new Date(), k)).rejects.toMatchObject({ code: "not_waiting" });
    expect(await decide(c.id, ap, { kind: "ask_info", question: "Please send the receipt" })).toMatchObject({ status: "info_requested" });
    expect((await inbox(c.studentPersonId, "claim.info_requested"))[0]!.vars.question).toBe("Please send the receipt");
    // A plain message is only a message: the claim waits for the answer (and the student can still add the document).
    await say("I will upload it tomorrow.");
    expect((await getClaim(db, c.id))!.status).toBe("info_requested");
    // The submitted details and documents stay a record; a new document can be added for the answer.
    await expect(saveDraft(db, { ...student, purpose: "changed" }, new Date(), k)).rejects.toMatchObject({ code: "illegal_move" });
    const { documentId } = await attachDocument(db, { ...student, file: png(), kind: "claim_proof" }, {}, new Date(), { scanner: new FakeScanner() }, k);
    await expect(attachDocument(db, { ...student, file: png(), documentId }, {}, new Date(), { scanner: new FakeScanner() }, k)).rejects.toMatchObject({ code: "illegal_move" });
    await answerQuestion(db, { ...student, body: "Receipt attached." }, new Date(), k);
    expect((await getClaim(db, c.id))!.status).toBe("awaiting_approver");
    expect(await assignee(c.id)).toBe(ap);
    expect((await inbox(ap, "claim.info_answered"))[0]!.vars.claim).toBe(c.ref);
    expect(await inbox(ap, "message.received")).toHaveLength(1); // the plain message only; the answer is told once, as above
    await expect(attachDocument(db, { ...student, file: png() }, {}, new Date(), { scanner: new FakeScanner() }, k)).rejects.toMatchObject({ code: "illegal_move" });
    expect(await decide(c.id, ap, { kind: "approve" })).toMatchObject({ status: "approved" });
  });

  it("an answer is refused after the deadline, checked like a new claim, and goes to another approver when the one who asked is gone", async () => {
    const ap = await makeApprover(db);
    const [a, b] = [await claimFor(500, await answerCategory()), await claimFor(500, await answerCategory())];
    for (const c of [a, b]) await decide(c.id, ap, { kind: "ask_info", question: "Receipt?" });
    // The same receipt sent with two answers: the second claim is marked for the approver (it stays in review, not flagged).
    const receipt = png();
    for (const c of [a, b]) {
      await attachDocument(db, { studentPersonId: c.studentPersonId, claimId: c.id, file: receipt, kind: "claim_proof" }, {}, new Date(), { scanner: new FakeScanner() }, k);
      await answerQuestion(db, { studentPersonId: c.studentPersonId, claimId: c.id, body: "Here it is." }, new Date(), k);
    }
    expect((await getClaim(db, b.id))!.status).toBe("awaiting_approver");
    expect((await claimFlags(db, b.id)).map((f) => f.matchedClaimId)).toContain(a.id);
    // Past the deadline (before the timer job has run), the answer is refused.
    const late = await claimFor(500, await answerCategory());
    await decide(late.id, ap, { kind: "ask_info", question: "Receipt?" });
    const after = new Date((await getClaim(db, late.id))!.timerDueAt!.getTime() + 1000);
    await expect(answerQuestion(db, { studentPersonId: late.studentPersonId, claimId: late.id, body: "late" }, after, k)).rejects.toMatchObject({ code: "illegal_move" });
    // The approver who asked is paused meanwhile: the answer goes to another approver at once, who is told.
    const gone = await claimFor(500, await answerCategory());
    await decide(gone.id, ap, { kind: "ask_info", question: "Receipt?" });
    const other = await makeApprover(db);
    await pauseApprover(db, { sponsorPersonId: await makeStaff(db, "sponsor"), approverPersonId: ap, reason: "on leave" }, new Date(), k);
    await answerQuestion(db, { studentPersonId: gone.studentPersonId, claimId: gone.id, body: "Here it is." }, new Date(), k);
    expect(await assignee(gone.id)).toBe(other);
    expect((await inbox(other, "claim.assigned")).map((n) => n.vars.claim)).toContain(gone.ref);
  });

  it("a part approval waits for the student: they accept it and it is funded for the part, nobody else can", async () => {
    const ap = await makeApprover(db);
    const c = await claimFor(800, await answerCategory());
    const mine = { claimId: c.id, studentPersonId: c.studentPersonId };
    await expect(acceptPartial(db, mine, new Date(), k)).rejects.toMatchObject({ code: "not_waiting" }); // nothing to accept yet
    expect(await decide(c.id, ap, { kind: "approve_part", amountPaise: rupees(300), note: "only the books are covered" })).toMatchObject({ status: "partly_approved" });
    await expect(acceptPartial(db, { claimId: c.id, studentPersonId: await student(db) }, new Date(), k)).rejects.toMatchObject({ code: "not_found" });
    const capUsed = (await approverDashboard(db, ap)).approvedTodayPaise; // the part counts toward the approver's cap when they decide it
    expect(capUsed).toBeGreaterThanOrEqual(rupees(300));
    const r = await acceptPartial(db, mine, new Date(), k);
    expect(r).toMatchObject({ status: "approved", amountApprovedPaise: rupees(300) });
    expect((await approverDashboard(db, ap)).approvedTodayPaise).toBe(capUsed); // and not again when the student accepts
    expect((await getClaim(db, c.id))!).toMatchObject({ status: r.funded, amountApprovedPaise: rupees(300) });
    await expect(acceptPartial(db, mine, new Date(), k)).rejects.toMatchObject({ code: "not_waiting" });
    // Past the reply time (before the timer job has run), accepting is refused; cancelling is still possible.
    const late = await claimFor(800, await answerCategory());
    await decide(late.id, ap, { kind: "approve_part", amountPaise: rupees(300), note: "only the books are covered" });
    const after = new Date((await getClaim(db, late.id))!.timerDueAt!.getTime() + 1000);
    await expect(acceptPartial(db, { claimId: late.id, studentPersonId: late.studentPersonId }, after, k)).rejects.toMatchObject({ code: "illegal_move" });
    expect((await cancelClaim(db, { claimId: late.id, studentPersonId: late.studentPersonId }, after, k)).status).toBe("cancelled");
  });

  it("a flagged claim is decided like any other, and its flags are shown; the review shows the student, documents and history", async () => {
    const ap = await makeApprover(db);
    const who = await student(db);
    await flagStudent(db, { personId: who, reason: "write_off" }, new Date(), k);
    const c = await submittedClaim(db, who, await categoryWith(db), "advance", 500);
    expect((await getClaim(db, c.id))!.status).toBe("flagged");
    expect(await assignee(c.id)).toBe(ap);
    const v = await reviewClaim(db, { claimId: c.id, personId: ap, roles: ["approver"] }, new Date(), {}, k);
    expect(v.student).toMatchObject({ personId: who, flagged: true });
    expect(v.student.name).not.toBeNull();
    expect(v.claim.ref).toBe(c.ref);
    expect(v.allowanceLeftPaise).toBeGreaterThan(0);
    expect(v.dueAt).not.toBeNull();
    expect((await db.query("SELECT 1 FROM audit_events WHERE actor_person_id = $1 AND action = 'view' AND entity_id = $2", [ap, who])).rows.length).toBeGreaterThan(0);

    expect(await decide(c.id, ap, { kind: "ask_info", question: "Why twice this month?" })).toMatchObject({ status: "info_requested" });
    expect(await assignee(c.id)).toBe(ap); // opening a flagged claim does not end the assignment
  });

  it("a conflict of interest is recorded and the claim goes back to round-robin, never to that approver", async () => {
    const ap = await makeApprover(db);
    const c = await claimFor();
    expect(await decide(c.id, ap, { kind: "conflict", note: "She is my cousin" })).toMatchObject({ status: "awaiting_approver" });
    expect(await assignee(c.id)).toBeNull();
    expect(await hasConflict(db, ap, c.studentPersonId)).toBe(true);
    expect((await db.query("SELECT end_reason FROM claim_assignments WHERE claim_id = $1", [c.id])).rows).toEqual([{ end_reason: "conflict" }]);
  });

  it("the dashboard counts the approver's own claims", async () => {
    const ap = await makeApprover(db);
    const cat = await categoryWith(db);
    const a = await claimFor(500, cat), b = await claimFor(700, cat);
    const d = await approverDashboard(db, ap);
    expect(d).toMatchObject({ status: "active", queue: 2, emergency: 0, secondApprovals: 0, bills: 0, appeals: 0, approvedTodayPaise: 0 });
    expect(d.items.map((i) => i.id).sort()).toEqual([a.id, b.id].sort());
  });
});
