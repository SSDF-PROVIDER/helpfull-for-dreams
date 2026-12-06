import { afterAll, describe, expect, it } from "vitest";
import { getDraftView, saveDraft, submitDraft } from "../claim-form";
import { CURRENT_DECLARATION } from "../declaration";
import { IST_OFFSET_MS } from "../time";
import { approveRuleChange, proposeRuleChange, ruleSetVersion } from "../settings";
import { COURSE_TYPES, categoryWith, courseEnd, draftInput, student, submittedClaim, walk } from "./claim-flow-helper";
import { hasDb, k, testPool } from "./helpers";
import { makeStaff } from "./students-helper";

describe.skipIf(!hasDb)("course claims, paid in two parts (#43)", () => {
  const db = testPool();
  afterAll(() => db.end());
  const submit = (s: string, claimId: string, at = new Date()) => submitDraft(db, { claimId, studentPersonId: s, declarationVersion: CURRENT_DECLARATION, accepted: true }, at, k);
  const course = (s: string, categoryId: string, over: { courseEndDate?: string } = {}) =>
    saveDraft(db, { studentPersonId: s, categoryId, claimType: "staged", ...draftInput("staged", 4000), ...over }, new Date(), k);
  /** The day `days` after a YYYY-MM-DD date, worked out on its own (not with the code under test). */
  const END = courseEnd(); // a few months from today
  const plusDays = (date: string, days: number) => new Date(Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10) + days)).toISOString().slice(0, 10);
  /** The India calendar day on which the due instant falls just before it ends: the last day the proof is still on time. */
  const lastOnTimeDay = (due: Date) => new Date(due.getTime() - 1 + IST_OFFSET_MS).toISOString().slice(0, 10);

  it("submitting stores the share paid first and when the proof is due, from the rules in force", async () => {
    const s = await student(db), cat = await categoryWith(db, { claimTypes: COURSE_TYPES });
    const view = await course(s, cat, { courseEndDate: END });
    const claim = await submit(s, view.claim.id);
    const rules = (await ruleSetVersion(db, claim.ruleVersion))!.values;
    expect(claim.firstPartPct).toBe(rules.course_first_part_pct);
    expect(lastOnTimeDay(claim.proofDueAt!)).toBe(plusDays(END, rules.course_proof_due_days));
    const stored = await getDraftView(db, claim.id, s);
    expect(stored.course).toEqual({ firstPartPct: rules.course_first_part_pct, proofDueAt: claim.proofDueAt });
  });
  it("by the plan's defaults that is 60% first and the proof due 30 days after the course ends", async () => {
    const { DEFAULTS } = await import("../settings");
    expect(DEFAULTS).toMatchObject({ course_first_part_pct: 60, course_proof_due_days: 30 });
  });
  it("the share can be set to 40%, and then applies only to claims submitted afterwards", async () => {
    const [a, b] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")];
    const cat = await categoryWith(db, { claimTypes: COURSE_TYPES });
    const s1 = await student(db), s2 = await student(db);
    const before = await submit(s1, (await course(s1, cat, { courseEndDate: END })).claim.id);
    const original = (await ruleSetVersion(db, before.ruleVersion))!.values.course_first_part_pct;
    const change = async (pct: number) => approveRuleChange(db, { id: await proposeRuleChange(db, { proposedBy: a, changes: { course_first_part_pct: pct }, reason: "test" }, new Date(), k), approvedBy: b }, new Date(), k);
    try {
      await change(40);
      const after = await submit(s2, (await course(s2, cat, { courseEndDate: END })).claim.id);
      expect(after.firstPartPct).toBe(40);
      expect((await getDraftView(db, before.id, s1)).course!.firstPartPct).toBe(original); // the earlier claim keeps what it was submitted under
    } finally { await change(original); }
  });
  it("the course end date is needed, and must be a real date not more than five years ahead", async () => {
    const s = await student(db), cat = await categoryWith(db, { claimTypes: COURSE_TYPES });
    const view = await saveDraft(db, { studentPersonId: s, categoryId: cat, claimType: "staged", amountPaise: 400_000, purpose: "Course" }, new Date(), k);
    await expect(submit(s, view.claim.id)).rejects.toMatchObject({ code: "incomplete", message: expect.stringContaining("the date the course ends") });
    for (const bad of ["2027-02-30", "soon", "31/03/2027", "2099-01-01", courseEnd(-1)]) {
      await expect(saveDraft(db, { studentPersonId: s, claimId: view.claim.id, courseEndDate: bad }, new Date(), k), bad).rejects.toMatchObject({ code: "incomplete", message: expect.stringContaining("course end date") });
    }
    const ok = await saveDraft(db, { studentPersonId: s, claimId: view.claim.id, courseEndDate: END }, new Date(), k);
    expect(ok.details.courseEndDate).toBe(END);
    expect((await saveDraft(db, { studentPersonId: s, claimId: view.claim.id, courseEndDate: "" }, new Date(), k)).details.courseEndDate).toBeNull(); // can be cleared
  });
  it("a second course is blocked while the first is unfinished, but a reimbursement for a course is not", async () => {
    const s = await student(db), cat = await categoryWith(db, { claimTypes: COURSE_TYPES });
    const second = await course(s, cat, { courseEndDate: END }); // drafted first, while nothing was outstanding
    const first = await submittedClaim(db, s, cat, "staged", 3000);
    await expect(submit(s, second.claim.id)).rejects.toMatchObject({ code: "not_eligible", message: expect.stringContaining(first.ref) });
    await walk(db, first.id, s, "cancelled");
    await expect(submit(s, second.claim.id)).resolves.toMatchObject({ status: "awaiting_approver" }); // the first one ended: the next may go
  });
  it("only a course claim carries the two-part terms: the database refuses them anywhere else, or one without the other", async () => {
    const s = await student(db), cat = await categoryWith(db, { claimTypes: COURSE_TYPES });
    const advance = await submittedClaim(db, s, cat, "advance", 500);
    await expect(db.query("UPDATE claims SET first_part_pct = 60, proof_due_at = now() WHERE id = $1", [advance.id])).rejects.toThrow(/claims_course_fields/);
    const staged = await submittedClaim(db, await student(db), cat, "staged", 500);
    await expect(db.query("UPDATE claims SET proof_due_at = NULL WHERE id = $1", [staged.id])).rejects.toThrow(/claims_course_fields/);
    expect((await db.query<{ first_part_pct: number | null }>("SELECT first_part_pct FROM claims WHERE id = $1", [advance.id])).rows[0]!.first_part_pct).toBeNull();
  });
});
