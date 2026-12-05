import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { approveCategoryChange, proposeCategoryChange } from "../categories";
import { ClaimError, cancelClaim, claimTimeline, createDraft, getClaim, moveClaim, submitClaim } from "../claims";
import { rupees } from "../money";
import { DAY_MS } from "../time";
import { currentRuleSet } from "../settings";
import { hasDb, k, testPool } from "./helpers";
import { makeStaff, makeStudent } from "./students-helper";

/** What submitting re-checks, and what a made-up claim id does (found by reviewing #40). */
describe.skipIf(!hasDb)("claims: checks at submit, and bad ids", () => {
  const db = testPool();
  afterAll(() => db.end());

  const sponsors = async () => [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")] as const;
  async function category() {
    const [a, b] = await sponsors();
    const id = await proposeCategoryChange(db, { proposedBy: a, op: "create", reason: "test", data: {
      name: `Review ${randomUUID().slice(0, 8)}`, group: "Test", description: "", supportPeriod: "per_incident", minPaise: rupees(100), typicalPaise: rupees(1000), maxPaise: rupees(100_000),
      claimTypes: ["reimbursement", "advance"], health: false, emergency: false } }, new Date(), k);
    return { categoryId: (await approveCategoryChange(db, { id, approvedBy: b }, new Date(), k)).categoryId, a, b };
  }
  const change = async (c: { categoryId: string; a: string; b: string }, p: { op: "retire" | "edit"; data?: { claimTypes: ("reimbursement" | "advance")[] } }) =>
    approveCategoryChange(db, { id: await proposeCategoryChange(db, { proposedBy: c.a, categoryId: c.categoryId, reason: "test", ...p }, new Date(), k), approvedBy: c.b }, new Date(), k);
  async function draft(at = new Date()) {
    const student = (await makeStudent(db)).personId, cat = await category();
    const claim = await createDraft(db, { studentPersonId: student, categoryId: cat.categoryId, claimType: "advance", amountRequestedPaise: rupees(500) }, at, k);
    return { student, cat, claim };
  }

  describe("a draft is checked again when it is submitted", () => {
    it("a draft that is still fine is submitted", async () => {
      const { student, claim } = await draft();
      await expect(submitClaim(db, { claimId: claim.id, studentPersonId: student }, new Date(), k)).resolves.toMatchObject({ claim: { status: "submitted" }, from: "draft" });
    });
    it("a category retired after the draft was started stops it", async () => {
      const { student, cat, claim } = await draft();
      await change(cat, { op: "retire" });
      await expect(submitClaim(db, { claimId: claim.id, studentPersonId: student }, new Date(), k)).rejects.toMatchObject({ code: "retired" });
      expect((await getClaim(db, claim.id))!.status).toBe("draft");
    });
    it("a category that stopped allowing this kind of claim stops it", async () => {
      const { student, cat, claim } = await draft();
      await change(cat, { op: "edit", data: { claimTypes: ["reimbursement"] } });
      await expect(submitClaim(db, { claimId: claim.id, studentPersonId: student }, new Date(), k)).rejects.toMatchObject({ code: "type_not_allowed" });
    });
    it("a student who may no longer claim cannot submit what they started", async () => {
      const { student, claim } = await draft();
      await db.query("UPDATE students SET status = 'suspended' WHERE person_id = $1", [student]);
      await expect(submitClaim(db, { claimId: claim.id, studentPersonId: student }, new Date(), k)).rejects.toMatchObject({ code: "not_eligible", status: 403 });
    });
    it("a draft whose time has run out cannot be submitted, even before the timer job has marked it expired", async () => {
      const { student, claim } = await draft();
      const days = (await currentRuleSet(db)).values.draft_expiry_days;
      const afterDeadline = new Date(claim.createdAt.getTime() + (days + 2) * DAY_MS);
      await expect(submitClaim(db, { claimId: claim.id, studentPersonId: student }, afterDeadline, k)).rejects.toMatchObject({ code: "illegal_move", message: expect.stringContaining("expired") });
      const beforeDeadline = new Date(claim.createdAt.getTime() + (days - 1) * DAY_MS);
      await expect(submitClaim(db, { claimId: claim.id, studentPersonId: student }, beforeDeadline, k)).resolves.toMatchObject({ claim: { status: "submitted" }, from: "draft" });
    });
    it("only submitting is re-checked: moves after it (an approver's, a cancel) are not blocked by the student's later status", async () => {
      const { student, claim } = await draft();
      await submitClaim(db, { claimId: claim.id, studentPersonId: student }, new Date(), k);
      await db.query("UPDATE students SET status = 'suspended' WHERE person_id = $1", [student]);
      await expect(cancelClaim(db, { claimId: claim.id, studentPersonId: student }, new Date(), k)).resolves.toMatchObject({ status: "cancelled" });
    });
  });

  describe("an id that is not a claim's is 'not found', never a server error", () => {
    for (const bad of ["abc", "", "123", "not-a-uuid", "00000000-0000-0000-0000-00000000000g", "../../etc/passwd", "'; DROP TABLE claims; --"]) {
      it(`${JSON.stringify(bad)}`, async () => {
        const student = (await makeStudent(db)).personId;
        expect(await getClaim(db, bad)).toBeNull();
        await expect(cancelClaim(db, { claimId: bad, studentPersonId: student }, new Date(), k)).rejects.toMatchObject({ code: "not_found", status: 404 });
        await expect(claimTimeline(db, bad, { kind: "student", personId: student })).rejects.toMatchObject({ code: "not_found" });
        await expect(submitClaim(db, { claimId: bad, studentPersonId: student }, new Date(), k)).rejects.toBeInstanceOf(ClaimError);
        await expect(moveClaim(db, { claimId: bad, to: "cancelled", actor: { kind: "system" } }, new Date(), k)).rejects.toMatchObject({ code: "not_found" });
      });
    }
    it("a real id of a claim that does not exist answers the same way", async () => {
      expect(await getClaim(db, randomUUID())).toBeNull();
    });
  });
});
