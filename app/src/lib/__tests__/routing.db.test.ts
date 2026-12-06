import { afterAll, describe, expect, it } from "vitest";
import { attachDocument, saveDraft, submitDraft } from "../claim-form";
import { claimTimeline, getClaim } from "../claims";
import { CURRENT_DECLARATION } from "../declaration";
import { flagStudent } from "../fraud";
import { rupees } from "../money";
import { billState, latestRouting, routeClaim, waitingFor } from "../routing";
import { withTransaction } from "../tx";
import { rescanPending } from "../documents";
import { approveRuleChange, currentRuleSet, proposeRuleChange } from "../settings";
import { periodWindow } from "../allowance";
import { DAY_MS } from "../time";
import { FakeScanner } from "../virus-scan";
import { jpeg, pdf } from "./files";
import { COURSE_TYPES, categoryWith, draftInput, readyReimbursement, student, submittedClaim } from "./claim-flow-helper";
import { hasDb, k, testPool } from "./helpers";
import { expectTruncateRefused } from "./truncate-helper";
import { makeStaff } from "./students-helper";

/** A claim that has been funded or is waiting for money: what an automatic approval ends as, depending on what the fund holds. */
const AUTO_END = ["auto_approved", "waiting_for_funds", "ready_to_pay"];

describe.skipIf(!hasDb)("routing and automatic approval (#39)", () => {
  const db = testPool();
  afterAll(() => db.end());

  // A category where Min is 500, Typical 1,500 and Max is large, so each test places an amount exactly where it wants it.
  const category = (o: Parameters<typeof categoryWith>[1] = {}) => categoryWith(db, { minRupees: 500, typicalRupees: 1500, maxRupees: 500_000, ...o });
  const submit = (s: string, claimId: string, at = new Date()) => submitDraft(db, { claimId, studentPersonId: s, declarationVersion: CURRENT_DECLARATION, accepted: true }, at, k);
  /** Submits a reimbursement with its bill. */
  async function reimbursement(s: string, cat: string, amount: number, at = new Date()) {
    const view = await readyReimbursement(db, s, cat, amount, at);
    return { id: view.claim.id, claim: await submit(s, view.claim.id, at) };
  }
  async function advance(s: string, cat: string, amount: number, at = new Date()) {
    const view = await saveDraft(db, { studentPersonId: s, categoryId: cat, claimType: "advance", ...draftInput("advance", amount, at) }, at, k);
    return { id: view.claim.id, claim: await submit(s, view.claim.id, at) };
  }
  const decision = async (claimId: string) => (await latestRouting(db, claimId))!;
  /** How many automatic approvals a student gets a month under the rules in force (not assumed: other tests may have changed it). */
  const monthlyLimit = async () => (await currentRuleSet(db)).values.auto_approvals_per_month;

  describe("automatic approval", () => {
    it("a reimbursement within Typical, with its bill, is approved automatically, handed to the funds step, and the decision is stored with the rules it used", async () => {
      const s = await student(db), cat = await category();
      const { id, claim } = await reimbursement(s, cat, 1500); // exactly Typical
      expect(AUTO_END).toContain(claim.status);
      expect(claim.status).not.toBe("auto_approved"); // handed on: set aside, or waiting for money
      expect(await decision(id)).toMatchObject({ route: "auto", reasons: ["auto_reimbursement"], secondApproval: false, ruleVersion: claim.ruleVersion, autosBefore: 0 });
      const events = (await db.query<{ to_status: string; reason: string | null }>("SELECT to_status, reason FROM claim_events WHERE claim_id = $1 ORDER BY id", [id])).rows;
      expect(events.map((e) => e.to_status).slice(0, 3)).toEqual(["draft", "submitted", "auto_approved"]);
      expect(events[2]!.reason).toBe("automatic approval");
    });
    it("an advance within the category's Min is approved automatically, and needs no bill yet", async () => {
      const s = await student(db), cat = await category();
      const { id, claim } = await advance(s, cat, 500); // exactly Min
      expect(AUTO_END).toContain(claim.status);
      expect(await decision(id)).toMatchObject({ route: "auto", reasons: ["auto_advance"] });
    });
    it("the edges: Typical and Min are automatic, one paise above goes to a person", async () => {
      const cat = await category();
      const over = await (async () => { const s = await student(db); const view = await readyReimbursement(db, s, cat, 1500, new Date()); await db.query("UPDATE claims SET amount_requested_paise = $2 WHERE id = $1", [view.claim.id, rupees(1500) + 1]); return submit(s, view.claim.id); })();
      expect(over.status).toBe("awaiting_approver");
      expect((await decision(over.id)).reasons).toEqual(["over_typical"]);
      const adv = await (async () => { const s = await student(db); const view = await saveDraft(db, { studentPersonId: s, categoryId: cat, claimType: "advance", ...draftInput("advance", 500) }, new Date(), k); await db.query("UPDATE claims SET amount_requested_paise = $2 WHERE id = $1", [view.claim.id, rupees(500) + 1]); return submit(s, view.claim.id); })();
      expect(adv.status).toBe("awaiting_approver");
      expect((await decision(adv.id)).reasons).toEqual(["advance_over_min"]);
    });
    it("an advance above the Min goes to a person, even when it is below Typical", async () => {
      const s = await student(db), cat = await category();
      const { id, claim } = await advance(s, cat, 1000);
      expect(claim.status).toBe("awaiting_approver");
      expect(await decision(id)).toMatchObject({ route: "approver", reasons: ["advance_over_min"] });
    });
    it("a reimbursement above Typical goes to a person, with the reason", async () => {
      const s = await student(db), cat = await category();
      const { id, claim } = await reimbursement(s, cat, 1600);
      expect(claim.status).toBe("awaiting_approver");
      expect(await decision(id)).toMatchObject({ route: "approver", reasons: ["over_typical"], secondApproval: false });
    });
  });

  describe("a bill that has not been checked", () => {
    /** A small reimbursement whose bills were attached with the given scanners (down = waiting in quarantine). */
    async function withBills(s: string, cat: string, scanners: boolean[]) {
      const view = await saveDraft(db, { studentPersonId: s, categoryId: cat, claimType: "reimbursement", ...draftInput("reimbursement", 700) }, new Date(), k);
      for (const down of scanners) {
        const scanner = new FakeScanner(); scanner.down = down;
        await attachDocument(db, { studentPersonId: s, claimId: view.claim.id, file: jpeg("bill page") }, {}, new Date(), { scanner }, k);
      }
      return view.claim.id;
    }
    it("is never approved automatically: it goes to a person until the check has passed", async () => {
      const s = await student(db), cat = await category();
      const id = await withBills(s, cat, [true]);
      expect(await billState(db, id)).toBe("pending");
      const claim = await submit(s, id);
      expect(claim.status).toBe("awaiting_approver");
      expect(await decision(id)).toMatchObject({ route: "approver", reasons: ["bill_not_checked"] });
    });
    it("a claim with one checked page and one still waiting also goes to a person; all checked, it is automatic", async () => {
      const cat = await category(), s1 = await student(db), s2 = await student(db);
      const mixed = await withBills(s1, cat, [false, true]);
      expect(await billState(db, mixed)).toBe("pending");
      expect((await submit(s1, mixed)).status).toBe("awaiting_approver");
      const clean = await withBills(s2, cat, [false, false]);
      expect(await billState(db, clean)).toBe("clean");
      expect(AUTO_END).toContain((await submit(s2, clean)).status);
    });
    it("a newer version found infected later is ignored: the older clean version is what counts", async () => {
      const s = await student(db), cat = await category();
      const id = await withBills(s, cat, [false]);
      const docId = (await db.query<{ id: string }>("SELECT id FROM documents WHERE subject_id = $1", [id])).rows[0]!.id;
      const down = new FakeScanner(); down.down = true;
      await attachDocument(db, { studentPersonId: s, claimId: id, file: (await import("./files")).infectedJpeg(), documentId: docId }, {}, new Date(), { scanner: down }, k);
      expect(await billState(db, id)).toBe("pending"); // the newest version is waiting
      await rescanPending(db, { scanner: new FakeScanner() }, new Date(), k); // found infected and wiped
      expect(await billState(db, id)).toBe("clean");
    });
    it("no bill at all is its own reason", async () => {
      const s = await student(db), cat = await category({ emergency: true });
      expect(await billState(db, (await saveDraft(db, { studentPersonId: s, categoryId: cat, claimType: "advance", ...draftInput("advance", 100) }, new Date(), k)).claim.id)).toBe("none");
    });
  });

  describe("routing a claim that is already flagged", () => {
    it("never makes it automatic, whatever the caller says about the fraud checks, and does not fail", async () => {
      const cat = await category(), file = jpeg("route twice");
      const a = await student(db), b = await student(db);
      const draftWith = async (s: string) => {
        const view = await saveDraft(db, { studentPersonId: s, categoryId: cat, claimType: "reimbursement", ...draftInput("reimbursement", 100) }, new Date(), k);
        await attachDocument(db, { studentPersonId: s, claimId: view.claim.id, file }, {}, new Date(), { scanner: new FakeScanner() }, k);
        return view.claim.id;
      };
      await submit(a, await draftWith(a));
      const flagged = await submit(b, await draftWith(b));
      expect(flagged.status).toBe("flagged");
      const again = await withTransaction(db, (tx) => routeClaim(tx, flagged.id, [], new Date(), k)); // a caller that passes no hits
      expect(again.decision).toMatchObject({ route: "approver", reasons: ["flagged"] });
      expect(again.claim.status).toBe("flagged");
    });
  });

  describe("the monthly limit", () => {
    it("up to the monthly limit the claims go through automatically; the next one goes to a person, and each decision says how many came before", async () => {
      const limit = await monthlyLimit(), s = await student(db), cat = await category();
      const results = [];
      for (let n = 0; n <= limit; n++) results.push(await reimbursement(s, cat, 800 + n));
      expect(results.slice(0, limit).every((r) => AUTO_END.includes(r.claim.status))).toBe(true);
      expect(results[limit]!.claim.status).toBe("awaiting_approver");
      const decisions = await Promise.all(results.map((r) => decision(r.id)));
      expect(decisions.map((d) => d.autosBefore)).toEqual(results.map((_, n) => Math.min(n, limit)));
      expect(decisions[limit]).toMatchObject({ route: "approver", reasons: ["monthly_limit"] });
    });
    it("the count starts again with the next month", async () => {
      const limit = await monthlyLimit(), s = await student(db), cat = await category();
      for (let n = 0; n <= limit; n++) await reimbursement(s, cat, 800 + n);
      const nextMonth = new Date(periodWindow("monthly", new Date(), 6)!.to!.getTime() + DAY_MS); // the second day of next month
      const again = await reimbursement(s, cat, 790, nextMonth);
      expect(AUTO_END).toContain(again.claim.status);
      expect((await decision(again.id)).autosBefore).toBe(0);
    });
    it("only AUTOMATIC approvals count: claims a person decided do not use up the month", async () => {
      const s = await student(db), cat = await category();
      for (let n = 0; n < 3; n++) await reimbursement(s, cat, 1600 + n); // all above Typical: people decide them
      const small = await reimbursement(s, cat, 700);
      expect(AUTO_END).toContain(small.claim.status);
      expect((await decision(small.id)).autosBefore).toBe(0);
    });
    it("one student sending several at the same moment still gets exactly the monthly limit of automatic approvals", async () => {
      const limit = await monthlyLimit(), s = await student(db), cat = await category();
      const drafts = await Promise.all(Array.from({ length: limit + 1 }, (_, n) => readyReimbursement(db, s, cat, 700 + n)));
      const results = await Promise.all(drafts.map((d) => submit(s, d.claim.id)));
      expect(results.filter((c) => AUTO_END.includes(c.status))).toHaveLength(limit);
      expect(results.filter((c) => c.status === "awaiting_approver")).toHaveLength(1);
    });
    it("the limit is a setting: changed, the very next claim over the new limit goes to a person, and the decision names the new rule version", async () => {
      const [a, b] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")];
      const before = (await currentRuleSet(db)).values.auto_approvals_per_month;
      const change = async (n: number) => approveRuleChange(db, { id: await proposeRuleChange(db, { proposedBy: a, changes: { auto_approvals_per_month: n }, reason: "test" }, new Date(), k), approvedBy: b }, new Date(), k);
      try {
        const { version } = await change(before === 1 ? 2 : 1);
        const limit = before === 1 ? 2 : 1;
        const s = await student(db), cat = await category();
        const claims = [];
        for (let n = 0; n <= limit; n++) claims.push(await reimbursement(s, cat, 600 + n));
        const second = claims[limit]!;
        expect(claims.slice(0, limit).every((c) => AUTO_END.includes(c.claim.status))).toBe(true);
        expect(second.claim.status).toBe("awaiting_approver");
        expect(await decision(second.id)).toMatchObject({ reasons: ["monthly_limit"], ruleVersion: version });
        expect((await getClaim(db, second.id))!.ruleVersion).toBe(version);
      } finally { await change(before); }
    });
  });

  describe("never automatic", () => {
    it("a flagged claim stays FLAGGED for an approver and is never approved automatically, however small", async () => {
      const cat = await category(), file = jpeg("routing flag");
      const draftWith = async (s: string) => {
        const view = await saveDraft(db, { studentPersonId: s, categoryId: cat, claimType: "reimbursement", ...draftInput("reimbursement", 100) }, new Date(), k);
        await attachDocument(db, { studentPersonId: s, claimId: view.claim.id, file }, {}, new Date(), { scanner: new FakeScanner() }, k);
        return view.claim.id;
      };
      const [a, b] = [await student(db), await student(db)];
      const one = await submit(a, await draftWith(a)), two = await submit(b, await draftWith(b));
      expect(AUTO_END).toContain(one.status); // the first use of the file is clean
      expect(two.status).toBe("flagged"); // the second is a duplicate, and stays flagged
      expect(await decision(two.id)).toMatchObject({ route: "approver", reasons: ["flagged"] });
    });
    it("a flagged student's claims are never automatic", async () => {
      const s = await student(db), cat = await category();
      await flagStudent(db, { personId: s, reason: "write_off" }, new Date(), k);
      const { id, claim } = await reimbursement(s, cat, 100);
      expect(claim.status).toBe("flagged");
      expect(await decision(id)).toMatchObject({ route: "approver", reasons: ["flagged"] });
    });
    it("an emergency goes to an approver, however small", async () => {
      const s = await student(db), cat = await category({ emergency: true });
      const view = await saveDraft(db, { studentPersonId: s, categoryId: cat, claimType: "advance", ...draftInput("advance", 100), emergencyKind: "accident" }, new Date(), k);
      const claim = await submit(s, view.claim.id);
      expect(claim.status).toBe("awaiting_approver");
      expect(await decision(view.claim.id)).toMatchObject({ route: "approver", reasons: ["emergency"] });
    });
    it("a course goes to a SPONSOR: paid in two parts, and a reimbursement in a course category too", async () => {
      const s = await student(db), cat = await category({ claimTypes: COURSE_TYPES });
      const staged = await submittedClaim(db, s, cat, "staged", 400);
      expect(staged.status).toBe("awaiting_approver");
      expect(await decision(staged.id)).toMatchObject({ route: "sponsor", reasons: ["course"] });
      const s2 = await student(db);
      const view = await readyReimbursement(db, s2, cat, 400);
      await attachDocument(db, { studentPersonId: s2, claimId: view.claim.id, file: pdf("certificate"), kind: "completion_proof" }, {}, new Date(), { scanner: new FakeScanner() }, k);
      const paidBack = await submit(s2, view.claim.id);
      expect(paidBack.status).toBe("awaiting_approver");
      expect(await decision(paidBack.id)).toMatchObject({ route: "sponsor", reasons: ["course"] });
    });
  });

  describe("the second approval limit", () => {
    it("an amount above it is noted on the decision, an amount at it is not", async () => {
      const threshold = (await currentRuleSet(db)).values.two_approver_threshold_paise;
      const cat = await category({ minRupees: 500, typicalRupees: 100_000, maxRupees: 500_000 });
      const over = await reimbursement(await student(db), cat, threshold / 100 + 1);
      expect(over.claim.status).toBe("awaiting_approver");
      expect(await decision(over.id)).toMatchObject({ route: "approver", secondApproval: true });
      const at = await reimbursement(await student(db), cat, threshold / 100);
      expect((await decision(at.id)).secondApproval).toBe(false);
    });
    it("a course above it is noted too (then a second sponsor)", async () => {
      const cat = await category({ claimTypes: COURSE_TYPES });
      const big = await submittedClaim(db, await student(db), cat, "staged", 15_000);
      expect(await decision(big.id)).toMatchObject({ route: "sponsor", secondApproval: true });
    });
    it("a claim that needs a second approver is never automatic, even when its amount is within Typical (the limits are separate settings)", async () => {
      const [a, b] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")];
      const before = (await currentRuleSet(db)).values.two_approver_threshold_paise;
      const change = async (paise: number) => approveRuleChange(db, { id: await proposeRuleChange(db, { proposedBy: a, changes: { two_approver_threshold_paise: paise }, reason: "test" }, new Date(), k), approvedBy: b }, new Date(), k);
      try {
        await change(rupees(1000)); // the lowest allowed
        const cat = await category({ typicalRupees: 5000 });
        const { id, claim } = await reimbursement(await student(db), cat, 1500); // within Typical, above the second-approval limit
        expect(claim.status).toBe("awaiting_approver");
        expect(await decision(id)).toMatchObject({ route: "approver", reasons: ["needs_second_approval"], secondApproval: true });
      } finally { await change(before); }
    });
  });

  describe("the record", () => {
    it("a routing decision is write-once and cannot be emptied, and an automatic one can never carry a second approval", async () => {
      const { id } = await reimbursement(await student(db), await category(), 600);
      await expect(db.query("UPDATE claim_routing SET route = 'approver' WHERE claim_id = $1", [id])).rejects.toThrow(/write-once/);
      await expect(db.query("DELETE FROM claim_routing WHERE claim_id = $1", [id])).rejects.toThrow(/write-once/);
      await expectTruncateRefused(db, "claim_routing");
      await expect(db.query("INSERT INTO claim_routing (claim_id, route, reasons, second_approval, rule_version, autos_before, decided_at) VALUES ($1,'auto',ARRAY['auto_advance'],true,1,0,now())", [id])).rejects.toThrow();
      await expect(db.query("INSERT INTO claim_routing (claim_id, route, reasons, second_approval, rule_version, autos_before, decided_at) VALUES ($1,'approver',ARRAY[]::text[],false,1,0,now())", [id])).rejects.toThrow();
      await expect(db.query("INSERT INTO claim_routing (claim_id, route, reasons, second_approval, rule_version, autos_before, decided_at) VALUES ($1,'nobody',ARRAY['flagged'],false,1,0,now())", [id])).rejects.toThrow();
    });
    it("a claim that was not routed (a draft) has no decision", async () => {
      const s = await student(db), view = await saveDraft(db, { studentPersonId: s, categoryId: await category(), claimType: "advance", ...draftInput("advance", 100) }, new Date(), k);
      expect(await latestRouting(db, view.claim.id)).toBeNull();
    });
    it("the student's timeline shows the steps but not why: the reasons are for the approvers", async () => {
      const s = await student(db), cat = await category();
      const { id } = await reimbursement(s, cat, 1700);
      const items = await claimTimeline(db, id, { kind: "student", personId: s });
      expect(JSON.stringify(items)).not.toMatch(/over_typical|Typical|monthly_limit|flagged/i);
      expect(items.map((i) => i.to)).toEqual(["draft", "submitted", "awaiting_approver"]);
    });
  });

  describe("who is waiting for whom", () => {
    it("lists claims waiting for an approver and for a sponsor, oldest first, with flagged ones marked, and no others", async () => {
      const cat = await category(), courseCat = await category({ claimTypes: COURSE_TYPES });
      const person = await reimbursement(await student(db), cat, 1700);
      const course = await submittedClaim(db, await student(db), courseCat, "staged", 400);
      const small = await reimbursement(await student(db), cat, 100); // automatic: nobody to wait for
      const flaggedStudent = await student(db);
      await flagStudent(db, { personId: flaggedStudent, reason: "failed_post_check" }, new Date(), k);
      const flagged = await reimbursement(flaggedStudent, cat, 100);
      const approvers = await waitingFor(db, "approver", 5000), sponsors = await waitingFor(db, "sponsor", 5000);
      const find = (list: typeof approvers, id: string) => list.find((c) => c.id === id);
      expect(find(approvers, person.id)).toMatchObject({ flagged: false, status: "awaiting_approver" });
      expect(find(approvers, flagged.id)).toMatchObject({ flagged: true, status: "flagged" });
      expect(find(sponsors, course.id)).toMatchObject({ flagged: false });
      expect(find(approvers, course.id)).toBeUndefined();
      expect(find(sponsors, person.id)).toBeUndefined();
      expect(find(approvers, small.id)).toBeUndefined();
      expect(approvers.map((c) => c.submittedAt.getTime())).toEqual([...approvers.map((c) => c.submittedAt.getTime())].sort((x, y) => x - y));
    });
  });
});
