import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { runAssignment } from "../assignment";
import { attachDocument, saveDraft, submitDraft } from "../claim-form";
import type { Claim } from "../claims";
import { getClaim } from "../claims";
import { CURRENT_DECLARATION } from "../declaration";
import { rupees } from "../money";
import { approverDashboard, decideClaim, reviewClaim, sponsorQueue } from "../review";
import type { Decision } from "../review";
import { latestRouting } from "../routing";
import { currentRuleSet } from "../settings";
import { FakeScanner } from "../virus-scan";
import { makeApprover } from "./approvers-helper";
import { ADVANCE_PATH, categoryWith, courseEnd, draftInput, student, submittedClaim, walk } from "./claim-flow-helper";
import { hasDb, k, testPool } from "./helpers";
import { jpeg } from "./files";
import { makeStaff } from "./students-helper";

/** Course claims (#54): a sponsor decides them, never an approver and never automatically; over the second-approval amount a second, different sponsor confirms. */
describe.skipIf(!hasDb)("sponsor decisions for course claims (#54)", () => {
  const db = testPool();
  afterAll(() => db.end());
  // Approvers other files left behind would share the round-robin: they are paused, so each test has only its own.
  beforeEach(() => db.query("UPDATE approvers SET status = 'paused', pause_reason = 'set aside by a test' WHERE status = 'active'"));

  const as = (role: "approver" | "sponsor") => (personId: string) => ({ personId, roles: [role] });
  const approver = as("approver"), sponsor = as("sponsor");
  const decide = (claimId: string, who: { personId: string; roles: string[] }, decision: Decision) => decideClaim(db, { claimId, ...who, decision }, new Date(), k);
  const review = (claimId: string, who: { personId: string; roles: string[] }) => reviewClaim(db, { claimId, ...who }, new Date(), {}, k);
  const status = async (id: string) => (await getClaim(db, id))!.status;
  const assignee = async (id: string) => (await db.query<{ a: string | null }>("SELECT assigned_approver_id AS a FROM claims WHERE id = $1", [id])).rows[0]!.a;
  const told = async (person: string, template: string) => (await db.query<{ vars: Record<string, string> }>("SELECT vars FROM notifications WHERE person_id = $1 AND template = $2", [person, template])).rows;
  /** The second-approval amount in force, in rupees (read from the rules, never assumed). */
  const threshold = async () => (await currentRuleSet(db)).values.two_approver_threshold_paise / 100;
  const big = { limitRupees: 90_000, capRupees: 500_000 };

  const courseCategory = () => categoryWith(db, { claimTypes: ["reimbursement", "staged"] });
  /** A course claim, paid in two parts. */
  const staged = async (rupeesAsked: number): Promise<Claim> => submittedClaim(db, await student(db), await courseCategory(), "staged", rupeesAsked);
  /** A course fee claimed back: the bill AND the completion certificate (each a file nobody else used, or the fraud check flags the claim). */
  async function reimbursement(rupeesAsked: number): Promise<Claim> {
    const studentId = await student(db), categoryId = await courseCategory(), at = new Date(), deps = { scanner: new FakeScanner() };
    const view = await saveDraft(db, { studentPersonId: studentId, categoryId, claimType: "reimbursement", ...draftInput("reimbursement", rupeesAsked, at) }, at, k);
    await attachDocument(db, { studentPersonId: studentId, claimId: view.claim.id, file: jpeg(randomUUID()) }, {}, at, deps, k);
    await attachDocument(db, { studentPersonId: studentId, claimId: view.claim.id, file: jpeg(randomUUID()), kind: "completion_proof" }, {}, at, deps, k);
    return submitDraft(db, { claimId: view.claim.id, studentPersonId: studentId, declarationVersion: CURRENT_DECLARATION, accepted: true }, at, k);
  }
  const KINDS = [["paid in two parts", staged], ["a course fee claimed back", reimbursement]] as const;

  describe.each(KINDS)("a course claim, %s", (_name, make) => {
    it("is a sponsor's from the start: routed to the sponsors as a course, never given to an approver however many are free, and the sponsors are told", async () => {
      const s = await makeStaff(db, "sponsor"), a1 = await makeApprover(db, big), a2 = await makeApprover(db, big);
      const c = await make(2000);
      expect(await latestRouting(db, c.id)).toMatchObject({ route: "sponsor", reasons: expect.arrayContaining(["course"]) });
      expect(await status(c.id)).toBe("awaiting_approver");
      expect(await assignee(c.id)).toBeNull();
      expect(await runAssignment(db, new Date(), k, { claimIds: [c.id] })).toMatchObject({ assigned: 0 }); // the job leaves it alone too
      expect(await assignee(c.id)).toBeNull();
      expect((await told(s, "claim.course_waiting")).some((m) => m.vars.claim === c.ref)).toBe(true);
      for (const a of [a1, a2]) expect((await told(a, "claim.course_waiting")).filter((m) => m.vars.claim === c.ref)).toEqual([]);
      expect((await told(c.studentPersonId, "claim.course_waiting")).filter((m) => m.vars.claim === c.ref)).toEqual([]);
    });
    it("is never approved automatically, whatever its size", async () => {
      const c = await make(100);
      expect(await status(c.id)).not.toBe("auto_approved");
      expect((await latestRouting(db, c.id))!.route).not.toBe("auto");
    });
    it("shows in the sponsors' queue marked as a course, and never in an approver's", async () => {
      const s = await makeStaff(db, "sponsor"), a = await makeApprover(db, big), c = await make(2000);
      expect((await sponsorQueue(db, s)).find((r) => r.id === c.id)).toMatchObject({ ref: c.ref, course: true });
      expect((await approverDashboard(db, a)).items.map((i) => i.id)).not.toContain(c.id);
    });
    it("an approver can never open or decide it, even if it were forced onto them", async () => {
      const a = await makeApprover(db, big), c = await make(2000);
      await db.query("UPDATE claims SET assigned_approver_id = $2, assigned_at = now() WHERE id = $1", [c.id, a]);
      await expect(review(c.id, approver(a))).rejects.toMatchObject({ code: "not_found", status: 404 });
      await expect(decide(c.id, approver(a), { kind: "approve" })).rejects.toMatchObject({ code: "not_found" });
      expect(await status(c.id)).toBe("awaiting_approver");
    });
    it("the sponsor opens it with the course terms from the rules it was submitted under, and the opening is logged", async () => {
      const s = await makeStaff(db, "sponsor"), c = await make(2000), rules = (await currentRuleSet(db)).values;
      const v = await review(c.id, sponsor(s));
      expect(v.as).toBe("sponsor");
      expect(v.course).toEqual({ staged: _name === "paid in two parts", firstPartPct: rules.course_first_part_pct, endDate: _name === "paid in two parts" ? courseEnd() : null, secondApprovalOverPaise: rules.two_approver_threshold_paise });
      expect((await db.query("SELECT 1 FROM audit_events WHERE actor_person_id = $1 AND action = 'view' AND subject_person_id = $2", [s, c.studentPersonId])).rows.length).toBe(1);
    });

    describe("what the sponsor can do (up to the second-approval amount, their decision is final)", () => {
      it("approve: approved at once, set aside for payment (or queued for funds), the student told, no second person", async () => {
        const s = await makeStaff(db, "sponsor"), c = await make(2000);
        const r = await decide(c.id, sponsor(s), { kind: "approve" });
        expect(r).toMatchObject({ status: "approved", amountApprovedPaise: rupees(2000) });
        expect(await status(c.id)).toBe(r.funded);
        expect(await told(c.studentPersonId, "claim.approved")).toHaveLength(1);
      });
      it("approve part: sent to the student to accept, with the reason", async () => {
        const s = await makeStaff(db, "sponsor"), c = await make(2000);
        expect(await decide(c.id, sponsor(s), { kind: "approve_part", amountPaise: rupees(1200), note: "the fee is lower" })).toMatchObject({ status: "partly_approved", amountApprovedPaise: rupees(1200) });
        expect(await told(c.studentPersonId, "claim.partly_approved")).toHaveLength(1);
      });
      it("reject, with a reason and a note: the student is told why", async () => {
        const s = await makeStaff(db, "sponsor"), c = await make(2000);
        await expect(decide(c.id, sponsor(s), { kind: "reject", reason: "documents", note: "" })).rejects.toMatchObject({ code: "invalid" });
        expect(await decide(c.id, sponsor(s), { kind: "reject", reason: "documents", note: "The certificate is not readable" })).toMatchObject({ status: "rejected" });
        expect((await told(c.studentPersonId, "claim.rejected")).length).toBe(1);
      });
      it("ask for information: the claim goes back to the student", async () => {
        const s = await makeStaff(db, "sponsor"), c = await make(2000);
        expect(await decide(c.id, sponsor(s), { kind: "ask_info", question: "Which course is this for?" })).toMatchObject({ status: "info_requested" });
        expect(await told(c.studentPersonId, "claim.info_requested")).toHaveLength(1);
      });
      it("a conflict of interest is an approver's to declare, not a sponsor's", async () => {
        const s = await makeStaff(db, "sponsor"), c = await make(2000);
        await expect(decide(c.id, sponsor(s), { kind: "conflict", note: "I know the student" })).rejects.toMatchObject({ code: "invalid" });
        expect(await status(c.id)).toBe("awaiting_approver");
      });
      it("someone who is not a sponsor (a student, an admin) cannot open or decide it", async () => {
        const c = await make(2000), admin = await makeStaff(db, "admin");
        for (const who of [{ personId: c.studentPersonId, roles: ["student"] }, { personId: admin, roles: ["admin"] }]) {
          await expect(review(c.id, who)).rejects.toMatchObject({ code: "not_found" });
          await expect(decide(c.id, who, { kind: "approve" })).rejects.toMatchObject({ code: "not_found" });
        }
      });
    });

    describe("over the second-approval amount a second, different sponsor must confirm", () => {
      const over = async () => (await threshold()) + 1000;
      it("the first approval waits; the claim is not given to an approver (even a free one) and the OTHER sponsors are told", async () => {
        const [s1, s2] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")], a = await makeApprover(db, big);
        const c = await make(await over());
        expect(await decide(c.id, sponsor(s1), { kind: "approve" })).toMatchObject({ status: "awaiting_second_approval", amountApprovedPaise: rupees(await over()) });
        expect(await assignee(c.id)).toBeNull();
        expect(await runAssignment(db, new Date(), k, { claimIds: [c.id] })).toMatchObject({ assigned: 0 });
        expect(await assignee(c.id)).toBeNull();
        expect((await told(s2, "claim.course_second")).some((m) => m.vars.claim === c.ref)).toBe(true);
        expect((await told(s1, "claim.course_second")).filter((m) => m.vars.claim === c.ref)).toEqual([]); // not the sponsor who just approved
        expect((await told(a, "claim.second_approval")).filter((m) => m.vars.claim === c.ref)).toEqual([]);
        expect(await told(c.studentPersonId, "claim.approved")).toEqual([]); // the student hears nothing until it is decided
      });
      it("the first sponsor cannot give the second approval, and no approver can; it is in a different sponsor's queue and not theirs", async () => {
        const [s1, s2] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")], a = await makeApprover(db, big);
        const c = await make(await over());
        await decide(c.id, sponsor(s1), { kind: "approve" });
        await expect(decide(c.id, sponsor(s1), { kind: "approve" })).rejects.toMatchObject({ code: "not_found" });
        await db.query("UPDATE claims SET assigned_approver_id = $2, assigned_at = now() WHERE id = $1", [c.id, a]); // forced onto an approver
        await expect(decide(c.id, approver(a), { kind: "approve" })).rejects.toMatchObject({ code: "not_found" });
        await db.query("UPDATE claims SET assigned_approver_id = NULL, assigned_at = NULL WHERE id = $1", [c.id]);
        expect((await sponsorQueue(db, s1)).map((r) => r.id)).not.toContain(c.id);
        expect((await sponsorQueue(db, s2)).find((r) => r.id === c.id)).toMatchObject({ course: true, status: "awaiting_second_approval" });
      });
      it("a different sponsor confirms it: approved for exactly the amount the first approved, and the student is told once", async () => {
        const [s1, s2] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")], c = await make(await over());
        await decide(c.id, sponsor(s1), { kind: "approve" });
        await expect(decide(c.id, sponsor(s2), { kind: "approve_part", amountPaise: rupees(100), note: "less" })).rejects.toMatchObject({ code: "invalid" }); // a second approval confirms or rejects, never changes
        const r = await decide(c.id, sponsor(s2), { kind: "approve" });
        expect(r).toMatchObject({ status: "approved", amountApprovedPaise: rupees(await over()) });
        expect(await status(c.id)).toBe(r.funded);
        expect(await told(c.studentPersonId, "claim.approved")).toHaveLength(1);
      });
      it("a different sponsor can reject it instead", async () => {
        const [s1, s2] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")], c = await make(await over());
        await decide(c.id, sponsor(s1), { kind: "approve" });
        expect(await decide(c.id, sponsor(s2), { kind: "reject", reason: "amount_not_supported", note: "The fee is lower on the receipt" })).toMatchObject({ status: "rejected" });
        expect(await told(c.studentPersonId, "claim.rejected")).toHaveLength(1);
      });
      it("it is the APPROVED amount that counts: a part approval at the amount stands alone, one rupee above needs the second sponsor", async () => {
        const [s1, s2] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")], t = await threshold();
        const atLimit = await make(t + 2000), above = await make(t + 2000);
        expect(await decide(atLimit.id, sponsor(s1), { kind: "approve_part", amountPaise: rupees(t), note: "capped" })).toMatchObject({ status: "partly_approved" });
        expect(await decide(above.id, sponsor(s1), { kind: "approve_part", amountPaise: rupees(t + 1), note: "capped" })).toMatchObject({ status: "awaiting_second_approval" });
        const r = await decide(above.id, sponsor(s2), { kind: "approve" });
        expect(r).toMatchObject({ status: "partly_approved", amountApprovedPaise: rupees(t + 1) }); // still less than asked, so the student chooses
      });
      it("exactly at the amount needs no second sponsor", async () => {
        const s = await makeStaff(db, "sponsor"), c = await make(await threshold());
        expect(await decide(c.id, sponsor(s), { kind: "approve" })).toMatchObject({ status: "approved" });
      });
    });
  });

  it("the bill of an advance in a course category is still checked by an approver, who can open it; a course claim waiting for a decision is still never theirs", async () => {
    const a = await makeApprover(db, big), s = await student(db);
    const category = await categoryWith(db, { claimTypes: ["reimbursement", "advance", "staged"] }); // an advance here is a course claim too
    const c = await submittedClaim(db, s, category, "advance", 3000);
    expect(await latestRouting(db, c.id)).toMatchObject({ route: "sponsor", reasons: expect.arrayContaining(["course"]) });
    await expect(review(c.id, approver(a))).rejects.toMatchObject({ code: "not_found" }); // waiting for a decision: a sponsor's
    await walk(db, c.id, s, ...ADVANCE_PATH.bill_submitted!); // decided, paid, and the student's bill is in
    expect(await runAssignment(db, new Date(), k, { claimIds: [c.id] })).toMatchObject({ assigned: 1 }); // the bill goes to an approver as for any advance
    expect(await assignee(c.id)).toBe(a);
    expect((await review(c.id, approver(a))).as).toBe("approver"); // so they can open the claim to check it
    await expect(decide(c.id, approver(a), { kind: "approve" })).rejects.toMatchObject({ code: "not_waiting" }); // there is nothing for them to decide
  });
  it("contrast: a sponsor standing in for an approver on an ORDINARY claim still needs a second person at any amount", async () => {
    const s = await makeStaff(db, "sponsor");
    const c = await submittedClaim(db, await student(db), await categoryWith(db), "advance", 3000); // no approver exists: the job sends it to the sponsors
    await runAssignment(db, new Date(), k, { claimIds: [c.id] });
    expect((await latestRouting(db, c.id))).toMatchObject({ route: "sponsor" });
    expect(await decide(c.id, sponsor(s), { kind: "approve" })).toMatchObject({ status: "awaiting_second_approval" });
    expect((await sponsorQueue(db, s)).map((r) => r.id)).not.toContain(c.id);
  });
  it("contrast: an ordinary claim is not marked as a course in the sponsors' queue", async () => {
    const s = await makeStaff(db, "sponsor");
    const c = await submittedClaim(db, await student(db), await categoryWith(db), "advance", 3000);
    await runAssignment(db, new Date(), k, { claimIds: [c.id] });
    expect((await sponsorQueue(db, s)).find((r) => r.id === c.id)).toMatchObject({ course: false });
  });
});
