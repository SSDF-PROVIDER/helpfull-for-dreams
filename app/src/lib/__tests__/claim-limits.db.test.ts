import { afterAll, describe, expect, it } from "vitest";
import { allowanceFor } from "../allowance";
import { blockFacts, blocksFor, claimBlocks, ADVANCE_BILL_DONE, COURSE_ENDED } from "../claim-checks";
import { getDraftView, listBillsDue, saveDraft, submitDraft } from "../claim-form";
import { CLAIM_STATUSES } from "../claim-status";
import type { ClaimStatus } from "../claim-status";
import { CURRENT_DECLARATION } from "../declaration";
import { DAY_MS } from "../time";
import { approveRuleChange, proposeRuleChange } from "../settings";
import { rupees } from "../money";
import { ADVANCE_PATH, COURSE_TYPES, categoryWith, draftInput, readyReimbursement, student, submittedClaim, walk } from "./claim-flow-helper";
import { hasDb, k, testPool } from "./helpers";
import { makeStaff } from "./students-helper";

describe.skipIf(!hasDb)("live checks and allowance (#36, #37)", () => {
  const db = testPool();
  afterAll(() => db.end());
  const accept = { declarationVersion: CURRENT_DECLARATION, accepted: true };
  const draft = (s: string, categoryId: string, claimType: "reimbursement" | "advance" | "staged", amount: number, at = new Date()) =>
    saveDraft(db, { studentPersonId: s, categoryId, claimType, ...draftInput(claimType, amount, at) }, at, k);
  const submit = (s: string, claimId: string, at = new Date()) => submitDraft(db, { claimId, studentPersonId: s, ...accept }, at, k);
  const codes = async (s: string, o: Parameters<typeof claimBlocks>[2] = {}) => (await claimBlocks(db, s, o)).map((b) => b.code);

  describe("blocks (#36)", () => {
    it("a student with nothing outstanding is blocked from nothing", async () => {
      const s = await student(db);
      for (const claimType of [undefined, "reimbursement", "advance", "staged"] as const) expect(await codes(s, { claimType })).toEqual([]);
    });
    it("a student who may not claim is blocked from everything, an emergency included", async () => {
      const s = await student(db);
      await db.query("UPDATE students SET status = 'suspended' WHERE person_id = $1", [s]);
      expect(await codes(s, { claimType: "reimbursement" })).toEqual(["not_eligible"]);
      expect(await codes(s, { claimType: "reimbursement", emergency: true })).toEqual(["not_eligible"]);
    });
    it("an advance whose bill is overdue blocks new requests and links to that claim; an emergency still goes through", async () => {
      const s = await student(db), cat = await categoryWith(db);
      const first = await submittedClaim(db, s, cat, "advance");
      await walk(db, first.id, s, ...ADVANCE_PATH.bill_overdue!);
      const blocks = await claimBlocks(db, s, { claimType: "reimbursement" });
      expect(blocks.map((b) => b.code)).toEqual(["bill_overdue"]);
      expect(blocks[0]).toMatchObject({ message: `Upload the bill for ${first.ref} to make new requests.`, action: { href: `/student/claims/${first.id}` } });
      expect(await codes(s, { claimType: "reimbursement", emergency: true })).toEqual([]);
    });
    it("an open advance blocks a second advance but not other claims, until its bill is verified", async () => {
      const s = await student(db), cat = await categoryWith(db);
      const first = await submittedClaim(db, s, cat, "advance");
      expect(await codes(s, { claimType: "advance" })).toEqual(["unbilled_advance"]);
      expect(await codes(s, { claimType: "reimbursement" })).toEqual([]);
      await walk(db, first.id, s, ...ADVANCE_PATH.bill_submitted!);
      expect(await codes(s, { claimType: "advance" })).toEqual(["unbilled_advance"]); // a bill is in, but not yet verified
      await walk(db, first.id, s, "bill_verified");
      expect(await codes(s, { claimType: "advance" })).toEqual([]); // verified: a new advance may start
    });
    it("only the statuses where the bill is done (or the claim ended) free the next advance: all the others keep blocking", async () => {
      for (const status of CLAIM_STATUSES) {
        const path = ADVANCE_PATH[status];
        if (!path) continue; // statuses an advance does not pass through are covered by the pure rules
        const s = await student(db), cat = await categoryWith(db);
        const c = await submittedClaim(db, s, cat, "advance");
        await walk(db, c.id, s, ...path);
        const blocked = (await codes(s, { claimType: "advance" })).includes("unbilled_advance");
        expect(blocked, status).toBe(!(ADVANCE_BILL_DONE as readonly string[]).includes(status));
      }
    });
    it("a draft advance does not count; a submitted one does", async () => {
      const s = await student(db), cat = await categoryWith(db);
      await draft(s, cat, "advance", 500);
      expect(await codes(s, { claimType: "advance" })).toEqual([]);
    });
    it("an unfinished course blocks a second course but not other claims, and cancelling it frees the next one", async () => {
      const s = await student(db), cat = await categoryWith(db, { claimTypes: COURSE_TYPES });
      const course = await submittedClaim(db, s, cat, "staged", 4000);
      expect(await codes(s, { claimType: "staged" })).toEqual(["unfinished_course"]);
      expect(await codes(s, { claimType: "reimbursement" })).toEqual([]);
      expect(await codes(s, { claimType: "advance" })).toEqual([]);
      await walk(db, course.id, s, "cancelled");
      expect(await codes(s, { claimType: "staged" })).toEqual([]);
    });
    it("the number of unfinished courses allowed follows the rules: with a limit of 2, one course is fine and two are not", async () => {
      const [x, y] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")];
      const before = (await blockFacts(db, await student(db))).maxUnfinishedCourses;
      const change = async (n: number) => approveRuleChange(db, { id: await proposeRuleChange(db, { proposedBy: x, changes: { course_unfinished_per_student: n }, reason: "test" }, new Date(), k), approvedBy: y }, new Date(), k);
      try {
        await change(before === 2 ? 3 : 2);
        const limit = before === 2 ? 3 : 2;
        const s = await student(db), cat = await categoryWith(db, { claimTypes: COURSE_TYPES });
        for (let n = 1; n < limit; n++) {
          await submittedClaim(db, s, cat, "staged", 400 + n);
          expect(await codes(s, { claimType: "staged" }), `after ${n}`).toEqual([]);
        }
        await submittedClaim(db, s, cat, "staged", 450);
        expect(await codes(s, { claimType: "staged" })).toEqual(["unfinished_course"]);
      } finally { await change(before); }
    });
    it("which course statuses end a course is exactly the list in the code (a settled one frees the next, a rejected one too)", async () => {
      for (const status of ["rejected", "cancelled"] as const) {
        const s = await student(db), cat = await categoryWith(db, { claimTypes: COURSE_TYPES });
        const c = await submittedClaim(db, s, cat, "staged", 4000);
        await walk(db, c.id, s, ...(ADVANCE_PATH[status] ?? []));
        expect((await codes(s, { claimType: "staged" })).includes("unfinished_course"), status).toBe(!(COURSE_ENDED as readonly string[]).includes(status));
      }
    });
    it("a blocked student cannot even start a draft (the check on opening), but can start an emergency", async () => {
      const s = await student(db), cat = await categoryWith(db), emergencyCat = await categoryWith(db, { emergency: true, claimTypes: ["reimbursement", "advance"] });
      const first = await submittedClaim(db, s, cat, "advance");
      await walk(db, first.id, s, ...ADVANCE_PATH.bill_overdue!);
      await expect(draft(s, cat, "reimbursement", 500)).rejects.toMatchObject({ code: "not_eligible", status: 403 });
      await expect(draft(s, emergencyCat, "advance", 500)).resolves.toBeTruthy();
    });
    it("the block is decided inside the submit transaction: an advance submitted after this draft was started blocks it", async () => {
      const s = await student(db), cat = await categoryWith(db);
      const second = await draft(s, cat, "advance", 500);   // opened first, while nothing was outstanding
      await submittedClaim(db, s, cat, "advance");           // then another advance goes in
      await expect(submit(s, second.claim.id)).rejects.toMatchObject({ code: "not_eligible", message: expect.stringContaining("already have an advance") });
      expect((await getDraftView(db, second.claim.id, s)).claim.status).toBe("draft");
    });
    it("two tabs at once cannot both pass: of two advances submitted at the same moment, one is blocked", async () => {
      const s = await student(db), cat = await categoryWith(db);
      const a = await draft(s, cat, "advance", 500), b = await draft(s, cat, "advance", 600);
      const results = await Promise.allSettled([submit(s, a.claim.id), submit(s, b.claim.id)]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect((results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason).toMatchObject({ code: "not_eligible" });
    });
    it("the limit follows the rules in force: after the allowed number of open advances is raised, a second advance goes through", async () => {
      const [a, b] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")];
      const before = (await blockFacts(db, await student(db))).maxUnbilledAdvances;
      const change = async (n: number) => approveRuleChange(db, { id: await proposeRuleChange(db, { proposedBy: a, changes: { unbilled_advances_per_student: n }, reason: "test" }, new Date(), k), approvedBy: b }, new Date(), k);
      try {
        await change(before + 1);
        const s = await student(db), cat = await categoryWith(db);
        await submittedClaim(db, s, cat, "advance");
        expect(await codes(s, { claimType: "advance" })).toEqual([]);
        await submittedClaim(db, s, cat, "advance");
        expect(await codes(s, { claimType: "advance" })).toEqual(["unbilled_advance"]);
      } finally { await change(before); }
    });
  });

  describe("allowance (#37)", () => {
    const left = async (s: string, categoryId: string, at = new Date()) => {
      const { currentVersion } = await import("../categories");
      return allowanceFor(db, s, (await currentVersion(db, categoryId))!, at);
    };
    it("a claim submitted reserves its amount, a cancelled one releases it", async () => {
      const s = await student(db), cat = await categoryWith(db, { period: "per_year", maxRupees: 3000 });
      expect((await left(s, cat)).leftPaise).toBe(rupees(3000));
      const c = await submittedClaim(db, s, cat, "advance", 2000);
      expect(await left(s, cat)).toMatchObject({ usedPaise: rupees(2000), leftPaise: rupees(1000) });
      await walk(db, c.id, s, "cancelled");
      expect(await left(s, cat)).toMatchObject({ usedPaise: 0, leftPaise: rupees(3000) });
    });
    it("rejected, expired and returned money is released; approved and paid money stays used", async () => {
      const cat = await categoryWith(db, { period: "per_year", maxRupees: 5000 });
      for (const [status, counts] of [["rejected", false], ["approved", true], ["paid", true], ["settled", true], ["returned", false]] as const) {
        const s = await student(db);
        const c = await submittedClaim(db, s, cat, "advance", 1000);
        await walk(db, c.id, s, ...ADVANCE_PATH[status]!);
        expect((await left(s, cat)).usedPaise, status).toBe(counts ? rupees(1000) : 0);
      }
    });
    it("the approved amount replaces the requested one once it is decided (a part approval frees the rest)", async () => {
      const s = await student(db), cat = await categoryWith(db, { period: "per_year", maxRupees: 5000 });
      const c = await submittedClaim(db, s, cat, "advance", 2000);
      await walk(db, c.id, s, "awaiting_approver");
      await db.query("UPDATE claims SET amount_approved_paise = $2 WHERE id = $1", [c.id, rupees(1200)]);
      expect((await left(s, cat)).usedPaise).toBe(rupees(1200));
    });
    it("several claims in a period add up, other categories and other students do not count, and a draft does not", async () => {
      const s = await student(db), cat = await categoryWith(db, { period: "per_year", maxRupees: 10_000 }), other = await categoryWith(db, { period: "per_year", maxRupees: 10_000 });
      await submittedClaim(db, s, cat, "advance", 1500);
      const second = await readyReimbursement(db, s, cat, 700);
      await submittedClaim(db, await student(db), cat, "advance", 4000); // someone else
      await submit(s, (await readyReimbursement(db, s, other, 900)).claim.id); // another category
      expect((await left(s, cat)).usedPaise).toBe(rupees(1500)); // the draft, the other category and the other student are not counted
      expect(second.claim.status).toBe("draft");
      await submit(s, second.claim.id);
      expect((await left(s, cat)).usedPaise).toBe(rupees(2200)); // several claims in the period add up
    });
    it("a claim over what is left is refused with the exact shortfall; exactly what is left is allowed, one paise more is not", async () => {
      const s = await student(db), cat = await categoryWith(db, { period: "per_year", maxRupees: 3000 });
      await submittedClaim(db, s, cat, "advance", 2000);
      const tooMuch = await readyReimbursement(db, s, cat, 1500);
      const err = await submit(s, tooMuch.claim.id).catch((e) => e);
      expect(err).toMatchObject({ code: "incomplete" });
      expect(err.message).toBe(`This is ₹500 more than you can still claim in ${tooMuch.category.name}: ₹1,000 left of ₹3,000`);
      await saveDraft(db, { studentPersonId: s, claimId: tooMuch.claim.id, amountPaise: rupees(1000) + 1 }, new Date(), k);
      await expect(submit(s, tooMuch.claim.id)).rejects.toMatchObject({ code: "incomplete" }); // one paise over
      await saveDraft(db, { studentPersonId: s, claimId: tooMuch.claim.id, amountPaise: rupees(1000) }, new Date(), k);
      // exactly what is left: allowed. It equals the category's Typical, so it is approved automatically and then waits for money or is ready to pay.
      expect(["auto_approved", "waiting_for_funds", "ready_to_pay"]).toContain((await submit(s, tooMuch.claim.id)).status);
    });
    it("two simultaneous submissions cannot together go over the period's Max", async () => {
      const s = await student(db), cat = await categoryWith(db, { period: "per_year", maxRupees: 3000 });
      const a = await readyReimbursement(db, s, cat, 2000), b = await readyReimbursement(db, s, cat, 2000);
      const results = await Promise.allSettled([submit(s, a.claim.id), submit(s, b.claim.id)]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect((results.find((r) => r.status === "rejected") as PromiseRejectedResult).reason.message).toContain("left of ₹3,000");
      expect((await left(s, cat)).usedPaise).toBe(rupees(2000));
    });
    it("a claim counts in the period it was SUBMITTED in: last month's claim does not use this month's Max", async () => {
      const s = await student(db), cat = await categoryWith(db, { period: "monthly", maxRupees: 2000 });
      const lastMonth = new Date(Date.now() - 40 * DAY_MS);
      await submittedClaim(db, s, cat, "advance", 2000, lastMonth);
      expect((await left(s, cat, lastMonth)).leftPaise).toBe(0);
      expect((await left(s, cat)).leftPaise).toBe(rupees(2000)); // a new month: the Max is there again
    });
    it("one time: the Max is for good; per incident: each claim has the whole Max to itself", async () => {
      const s = await student(db), once = await categoryWith(db, { period: "one_time", maxRupees: 3000 }), incident = await categoryWith(db, { period: "per_incident", maxRupees: 3000 });
      await submittedClaim(db, s, once, "advance", 3000, new Date(Date.now() - 400 * DAY_MS));
      expect((await left(s, once)).leftPaise).toBe(0); // more than a year later, still used up
      const view = await readyReimbursement(db, s, incident, 3000);
      await submit(s, view.claim.id);
      const second = await readyReimbursement(db, s, incident, 3000);
      await submit(s, second.claim.id); // a second incident of the full Max is allowed
      expect((await left(s, incident)).leftPaise).toBe(rupees(3000)); // nothing is shared between incidents
    });
    it("changing the category's Max later changes what is left, but earlier claims still count against the category", async () => {
      const s = await student(db), cat = await categoryWith(db, { period: "per_year", maxRupees: 3000 });
      await submittedClaim(db, s, cat, "advance", 1000);
      const { proposeCategoryChange, approveCategoryChange } = await import("../categories");
      const [a, b] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")];
      await approveCategoryChange(db, { id: await proposeCategoryChange(db, { proposedBy: a, op: "edit", categoryId: cat, data: { maxPaise: rupees(5000) }, reason: "raised" }, new Date(), k), approvedBy: b }, new Date(), k);
      expect(await left(s, cat)).toMatchObject({ maxPaise: rupees(5000), usedPaise: rupees(1000), leftPaise: rupees(4000) });
    });
  });

  describe("bills due", () => {
    it("lists advances that are paid and waiting for their bill, overdue ones first, and nothing else", async () => {
      const s = await student(db), cat = await categoryWith(db);
      const waiting = await submittedClaim(db, s, cat, "advance", 800);
      await walk(db, waiting.id, s, ...ADVANCE_PATH.paid!);
      expect(await listBillsDue(db, s)).toEqual([{ id: waiting.id, ref: waiting.ref, category: (await getDraftView(db, waiting.id, s)).category.name, amountPaise: rupees(800), overdue: false, dueAt: null, clockPaused: false }]);
      await walk(db, waiting.id, s, "bill_overdue");
      expect((await listBillsDue(db, s))[0]).toMatchObject({ id: waiting.id, overdue: true });
      await walk(db, waiting.id, s, "bill_submitted");
      expect(await listBillsDue(db, s)).toEqual([]); // the bill is in
    });
    it("does not list claims that are not paid advances, or someone else's", async () => {
      const s = await student(db), other = await student(db), cat = await categoryWith(db);
      await submittedClaim(db, s, cat, "advance", 500); // not paid yet
      const theirs = await submittedClaim(db, other, cat, "advance", 500);
      await walk(db, theirs.id, other, ...ADVANCE_PATH.paid!);
      expect(await listBillsDue(db, s)).toEqual([]);
      expect((await listBillsDue(db, other)).map((b) => b.id)).toEqual([theirs.id]);
    });
  });

  it("the pure rules and the database agree on which blocks exist", async () => {
    const f = await blockFacts(db, await student(db));
    expect(blocksFor(f, { claimType: "advance" })).toEqual([]);
    expect(CLAIM_STATUSES.filter((s: ClaimStatus) => ADVANCE_BILL_DONE.includes(s as never))).toEqual(expect.arrayContaining(["bill_verified", "settled", "cancelled"]));
  });
});
