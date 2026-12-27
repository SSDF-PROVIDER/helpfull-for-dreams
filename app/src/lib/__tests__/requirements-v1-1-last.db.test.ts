import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { runAssignment } from "../assignment";
import { categoryProblems } from "../categories";
import { documentSlots, missingDocuments } from "../claim-documents";
import { attachDocument, getDraftView, missingForSubmit, saveDraft, submitDraft } from "../claim-form";
import { getClaim } from "../claims";
import { CURRENT_DECLARATION } from "../declaration";
import { exceptionReasons } from "../exceptions";
import { addIncidentNote, listIncidents, myIncidents, reportIncident } from "../incidents";
import { rupees } from "../money";
import { authorize } from "../permissions";
import { destroyPersonData } from "../personal-data";
import { decideClaim, reviewClaim, withApprovers } from "../review";
import { heldUntil, nextReviewDay, reviewCycleProblems } from "../review-cycles";
import { askReviewer, giveAdvice, withdrawAsk } from "../reviewers";
import { currentRuleSet } from "../settings";
import { addIstDays, istDate } from "../time";
import { FakeScanner } from "../virus-scan";
import { makeApprover } from "./approvers-helper";
import { categoryWith, draftInput, student, submittedClaim } from "./claim-flow-helper";
import { png } from "./files";
import { hasDb, k, testPool } from "./helpers";
import { makeStaff } from "./students-helper";

/**
 * Requirements v1.1, the last part (2026-12-26): quotations (FR-04), review cycles (section 7), exceptional decisions
 * with their rationale (FR-14), reviewers who advise on the claims given to them (section 2), and incidents handled by
 * the owners apart from claims (FR-15).
 */
describe("requirements v1.1, the last part: the rules on their own", () => {
  it("a quotation is taken by an advance or a course, and needed when the category says so", () => {
    const plain = { emergency: false, course: false }, quoting = { ...plain, quotationRequired: true };
    expect(documentSlots(plain, "reimbursement")).toEqual([{ kind: "bill", required: true }]);
    expect(documentSlots({ ...plain, course: true }, "reimbursement").map((s) => s.kind)).toEqual(["bill", "completion_proof"]);
    expect(documentSlots(plain, "advance")).toEqual([{ kind: "quotation", required: false }]);
    expect(missingDocuments(quoting, "staged", [])).toEqual(["quotation"]);
    expect(missingDocuments(quoting, "staged", ["quotation"])).toEqual([]);
    expect(missingDocuments({ ...quoting, emergency: true }, "advance", [])).toEqual([]); // an emergency is proved afterwards
  });

  it("review days: weekly, every other week and monthly, the same day counting", () => {
    // 2027-01-04 is a Monday.
    expect(nextReviewDay("weekly", 1, "2027-01-04")).toBe("2027-01-04");
    expect(nextReviewDay("weekly", 5, "2027-01-04")).toBe("2027-01-08");
    expect(nextReviewDay("monthly", 3, "2027-01-04")).toBe("2027-02-03");
    const first = nextReviewDay("fortnightly", 1, "2027-01-04");
    expect(nextReviewDay("fortnightly", 1, istDate(new Date(Date.parse(`${first}T00:00:00Z`) + 86_400_000)))).toBe(istDate(new Date(Date.parse(`${first}T00:00:00Z`) + 14 * 86_400_000)));
    expect(reviewCycleProblems("weekly", 8)[0]).toMatch(/weekday/);
    expect(reviewCycleProblems("monthly", 31)[0]).toMatch(/1 to 28/);
    expect(reviewCycleProblems(null, 3)[0]).toMatch(/only with a review cycle/);
    expect(reviewCycleProblems(null, null)).toEqual([]);
    // An emergency is never held.
    expect(heldUntil({ emergency: true, reviewCycle: "monthly", reviewDay: 1 }, new Date(), new Date())).toBeNull();
    expect(categoryProblems({ name: "Help now", group: "Emergency", supportPeriod: "per_incident", minPaise: 100, typicalPaise: 200, maxPaise: 300, claimTypes: ["reimbursement"], health: false, emergency: true, reviewCycle: "weekly", reviewDay: 1 }))
      .toContain("an emergency category is never held for a review day: leave its review cycle empty");
  });

  it("a decision is exceptional when flagged, over the allowance or the whole cost, or when marked", () => {
    const f = { flagged: false, allowanceLeftPaise: rupees(5_000), totalCostPaise: rupees(10_000) };
    expect(exceptionReasons(f, rupees(4_000), false)).toEqual([]);
    expect(exceptionReasons({ ...f, flagged: true }, rupees(4_000), false)).toEqual(["flagged"]);
    expect(exceptionReasons(f, rupees(6_000), false)).toEqual(["over_allowance"]);
    expect(exceptionReasons({ ...f, allowanceLeftPaise: rupees(20_000) }, rupees(10_000), false)).toEqual(["full_cost"]);
    expect(exceptionReasons({ ...f, flagged: true }, null, false)).toEqual([]); // a rejection only when marked
    expect(exceptionReasons(f, null, true)).toEqual(["marked"]);
  });

  it("who may do what: reviewers advise only, everyone reports incidents, owners handle them", () => {
    expect(authorize(["reviewer"], "claim.advise").allowed).toBe(true);
    expect(authorize(["reviewer"], "claim.decide").allowed).toBe(false);
    expect(authorize(["reviewer"], "payments.disburse").allowed).toBe(false);
    expect(authorize(["sponsor"], "claim.ask_reviewer").allowed).toBe(true);
    expect(authorize(["approver"], "claim.ask_reviewer").allowed).toBe(false);
    for (const r of ["student", "approver", "sponsor", "admin", "volunteer", "reviewer"] as const) expect(authorize([r], "incident.report").allowed).toBe(true);
    expect(authorize(["sponsor"], "incident.handle").allowed).toBe(false);
    expect(authorize(["owner"], "incident.handle").allowed).toBe(true);
  });
});

describe.skipIf(!hasDb)("requirements v1.1, the last part", () => {
  const db = testPool();
  // Approvers other files left behind would share the round-robin: they are paused, so each test has only its own.
  beforeEach(() => db.query("UPDATE approvers SET status = 'paused', pause_reason = 'set aside by a test' WHERE status = 'active'"));
  afterAll(() => db.end());
  const scanner = new FakeScanner();
  const as = (role: string) => (personId: string) => ({ personId, roles: [role] });
  const approver = as("approver"), reviewer = as("reviewer");
  const assignee = async (id: string) => (await db.query<{ a: string | null }>("SELECT assigned_approver_id AS a FROM claims WHERE id = $1", [id])).rows[0]!.a;
  const inbox = async (person: string, template: string) => (await db.query("SELECT 1 FROM notifications WHERE person_id = $1 AND template = $2", [person, template])).rows.length;
  const exceptionsOf = async (claimId: string) => (await db.query<{ reasons: string[]; rationale: string; to_status: string }>("SELECT reasons, rationale, to_status FROM exceptional_decisions WHERE claim_id = $1", [claimId])).rows;
  const big = { limitRupees: 90_000, capRupees: 500_000 };

  it("FR-04: an advance in a category that asks for a quotation is sent only with one; a reimbursement takes none", async () => {
    const s = await student(db);
    const category = await categoryWith(db, { quotationRequired: true });
    const view = await saveDraft(db, { studentPersonId: s, categoryId: category, claimType: "advance", ...draftInput("advance", 500) }, new Date(), k);
    expect(await missingForSubmit(db, await getDraftView(db, view.claim.id, s))).toEqual(["a photo or PDF of the quotation"]);
    await expect(submitDraft(db, { claimId: view.claim.id, studentPersonId: s, declarationVersion: CURRENT_DECLARATION, accepted: true }, new Date(), k)).rejects.toMatchObject({ code: "incomplete" });
    await attachDocument(db, { studentPersonId: s, claimId: view.claim.id, file: png(), kind: "quotation" }, {}, new Date(), { scanner }, k);
    expect(await missingForSubmit(db, await getDraftView(db, view.claim.id, s))).toEqual([]);
    expect(await submitDraft(db, { claimId: view.claim.id, studentPersonId: s, declarationVersion: CURRENT_DECLARATION, accepted: true }, new Date(), k)).toMatchObject({ status: expect.any(String) });

    const r = await saveDraft(db, { studentPersonId: s, categoryId: category, claimType: "reimbursement", ...draftInput("reimbursement", 300) }, new Date(), k);
    await expect(attachDocument(db, { studentPersonId: s, claimId: r.claim.id, file: png(), kind: "quotation" }, {}, new Date(), { scanner }, k)).rejects.toThrow(/does not take a quotation/);
  });

  it("section 7: a category reviewed weekly holds a routine claim until its review day, then gives it to an approver", async () => {
    const tomorrow = istDate(addIstDays(new Date(), 1));
    const weekday = ((new Date(`${tomorrow}T00:00:00Z`).getUTCDay() + 6) % 7) + 1; // 1 = Monday
    const category = await categoryWith(db, { reviewCycle: "weekly", reviewDay: weekday });
    const a = await makeApprover(db, big);
    const c = await submittedClaim(db, await student(db), category, "advance", 500);
    expect((await getClaim(db, c.id))!.status).toBe("awaiting_approver");
    expect(await assignee(c.id)).toBeNull(); // waits for the review day
    await runAssignment(db, new Date(), k, { claimIds: [c.id] });
    expect(await assignee(c.id)).toBeNull(); // still: today is not the review day, and nobody falls back to the sponsors
    // The sponsors see it, read only, as waiting for its review day; then as with its approver.
    expect((await withApprovers(db, new Date(), k)).find((x) => x.id === c.id)).toMatchObject({ approverName: null, heldUntil: tomorrow });
    await runAssignment(db, addIstDays(new Date(), 1), k, { claimIds: [c.id] });
    expect(await assignee(c.id)).toBe(a);
    expect((await withApprovers(db, addIstDays(new Date(), 1), k)).find((x) => x.id === c.id)).toMatchObject({ status: "awaiting_approver", heldUntil: null });
  });

  it("FR-14: approving a flagged student's claim needs a rationale, which is kept; a rejection marked exceptional too", async () => {
    const a = await makeApprover(db, big);
    const s = await student(db);
    await db.query("INSERT INTO student_flags (person_id, reason, created_at) VALUES ($1, 'second_signup', now())", [s]);
    const category = await categoryWith(db);
    const c = await submittedClaim(db, s, category, "advance", 500);
    expect(await assignee(c.id)).toBe(a);
    await expect(decideClaim(db, { claimId: c.id, ...approver(a), decision: { kind: "approve" } }, new Date(), k)).rejects.toThrow(/exceptional decision \(Approved although the claim or the student is flagged\)/);
    expect(await decideClaim(db, { claimId: c.id, ...approver(a), decision: { kind: "approve" }, exception: { rationale: "Checked the ID card by phone; it is the same student." } }, new Date(), k)).toMatchObject({ amountApprovedPaise: rupees(500) });
    expect(await exceptionsOf(c.id)).toEqual([{ reasons: ["flagged"], rationale: "Checked the ID card by phone; it is the same student.", to_status: "approved" }]);

    const d = await submittedClaim(db, await student(db), category, "advance", 400);
    await expect(decideClaim(db, { claimId: d.id, ...approver(a), decision: { kind: "reject", reason: "other", note: "Not now" }, exception: { marked: true } }, new Date(), k)).rejects.toMatchObject({ code: "invalid" });
    await decideClaim(db, { claimId: d.id, ...approver(a), decision: { kind: "reject", reason: "other", note: "Not now" }, exception: { marked: true, rationale: "Outside the usual rules: a repeat of a refused claim." } }, new Date(), k);
    expect((await exceptionsOf(d.id))[0]).toMatchObject({ reasons: ["marked"], to_status: "rejected" });
  });

  it("section 2: a reviewer reads only the claim a sponsor gave them, advises once, and never decides", async () => {
    const a = await makeApprover(db, big);
    const [s, r] = [await makeStaff(db, "sponsor"), await makeStaff(db, "reviewer")];
    const category = await categoryWith(db);
    const c = await submittedClaim(db, await student(db), category, "advance", 600);
    const other = await submittedClaim(db, await student(db), category, "advance", 700);

    await expect(reviewClaim(db, { claimId: c.id, ...reviewer(r) }, new Date(), {}, k)).rejects.toMatchObject({ code: "not_found" }); // not asked yet
    await expect(askReviewer(db, { claimId: c.id, sponsorPersonId: a, reviewerPersonId: r, question: "Is this course worth it?" }, new Date(), k)).rejects.toMatchObject({ code: "not_allowed" }); // an approver does not ask
    const ask = await askReviewer(db, { claimId: c.id, sponsorPersonId: s, reviewerPersonId: r, question: "Is this course worth it?" }, new Date(), k);
    expect(await inbox(r, "review.asked")).toBe(1);
    await expect(askReviewer(db, { claimId: c.id, sponsorPersonId: s, reviewerPersonId: r, question: "Again?" }, new Date(), k)).rejects.toMatchObject({ code: "not_allowed" });

    const v = await reviewClaim(db, { claimId: c.id, ...reviewer(r) }, new Date(), {}, k);
    expect(v).toMatchObject({ as: "reviewer", ask: { id: ask, question: "Is this course worth it?" }, reviews: [] });
    expect(v.student.bankLast4).toBeNull(); // advising on the need, not the payment
    await expect(reviewClaim(db, { claimId: other.id, ...reviewer(r) }, new Date(), {}, k)).rejects.toMatchObject({ code: "not_found" }); // only the claim given
    await expect(decideClaim(db, { claimId: c.id, ...reviewer(r), decision: { kind: "approve" } }, new Date(), k)).rejects.toMatchObject({ code: "not_found" });

    await giveAdvice(db, { reviewId: ask, reviewerPersonId: r, advice: "approve", note: "Good course; the student has tried the free one." }, new Date(), k);
    expect([await inbox(s, "review.advised"), await inbox(a, "review.advised")]).toEqual([1, 1]); // the sponsor who asked and the claim's approver
    await expect(giveAdvice(db, { reviewId: ask, reviewerPersonId: r, advice: "decline", note: "Changed my mind" }, new Date(), k)).rejects.toMatchObject({ code: "not_allowed" });
    await expect(reviewClaim(db, { claimId: c.id, ...reviewer(r) }, new Date(), {}, k)).rejects.toMatchObject({ code: "not_found" }); // answered: closed to them
    expect((await reviewClaim(db, { claimId: c.id, ...approver(a) }, new Date(), {}, k)).reviews).toMatchObject([{ advice: "approve", adviceNote: "Good course; the student has tried the free one." }]);

    // A claim decided before the reviewer answers is closed to them: they no longer read it or advise.
    const r2 = await makeStaff(db, "reviewer");
    const ask3 = await askReviewer(db, { claimId: c.id, sponsorPersonId: s, reviewerPersonId: r2, question: "A second view?" }, new Date(), k);
    expect((await reviewClaim(db, { claimId: c.id, ...reviewer(r2) }, new Date(), {}, k)).ask).toMatchObject({ id: ask3 });
    await decideClaim(db, { claimId: c.id, ...approver(a), decision: { kind: "approve" } }, new Date(), k);
    await expect(reviewClaim(db, { claimId: c.id, ...reviewer(r2) }, new Date(), {}, k)).rejects.toMatchObject({ code: "not_found" });
    await expect(giveAdvice(db, { reviewId: ask3, reviewerPersonId: r2, advice: "approve", note: "Looks fine to me." }, new Date(), k)).rejects.toThrow(/decided before your advice/);

    // A withdrawn question closes the claim to the reviewer; a health claim is never given to one.
    const ask2 = await askReviewer(db, { claimId: other.id, sponsorPersonId: s, reviewerPersonId: r, question: "Thoughts?" }, new Date(), k);
    await withdrawAsk(db, { reviewId: ask2, sponsorPersonId: s }, new Date(), k);
    await expect(reviewClaim(db, { claimId: other.id, ...reviewer(r) }, new Date(), {}, k)).rejects.toMatchObject({ code: "not_found" });
    const health = await submittedClaim(db, await student(db), await categoryWith(db, { health: true }), "advance", 300);
    await expect(askReviewer(db, { claimId: health.id, sponsorPersonId: s, reviewerPersonId: r, question: "Thoughts?" }, new Date(), k)).rejects.toThrow(/health claim/);
    // Every row is a record.
    await expect(db.query("DELETE FROM claim_reviews WHERE id = $1", [ask])).rejects.toThrow(/never removed/);
  });

  it("FR-15: anyone reports an incident; only owners read it and record what was done; erasing the reporter makes it unreadable", async () => {
    const [s, staff, owner] = [await student(db), await makeStaff(db, "approver"), await makeStaff(db, "owner", "sponsor")];
    const id = await reportIncident(db, { personId: s, reporterRole: "student", kind: "harassment", report: "Someone keeps messaging me about my claim." }, new Date(), k);
    expect(await inbox(owner, "incident.reported")).toBe(1);
    expect(await myIncidents(db, s)).toMatchObject([{ id, kind: "harassment", status: "open" }]);
    // The audit log says it happened, never what it says.
    expect((await db.query<{ reason: string | null }>("SELECT reason FROM audit_events WHERE entity_id = $1 AND action = 'incident.reported'", [id])).rows).toEqual([{ reason: null }]);

    expect((await listIncidents(db, owner, k)).find((x) => x.id === id)).toMatchObject({ report: "Someone keeps messaging me about my claim.", reporterRole: "student", status: "open" });
    await addIncidentNote(db, { id, ownerPersonId: owner, note: "Called the student.", statusTo: "in_progress" }, new Date(), k);
    await addIncidentNote(db, { id, ownerPersonId: owner, note: "Spoke to the approver; it stopped.", statusTo: "closed" }, new Date(), k);
    await expect(addIncidentNote(db, { id, ownerPersonId: owner, note: "More" }, new Date(), k)).rejects.toMatchObject({ code: "not_allowed" });
    expect((await listIncidents(db, owner, k)).find((x) => x.id === id)!.notes.map((n) => [n.note, n.statusTo])).toEqual([["Called the student.", "in_progress"], ["Spoke to the approver; it stopped.", "closed"]]);
    await expect(db.query("UPDATE incidents SET status = 'open', status_changed_at = NULL WHERE id = $1", [id])).rejects.toThrow(/only moves on/);

    // The limit on open reports is a setting.
    const limit = (await currentRuleSet(db)).values.incident_open_per_reporter;
    for (let n = 0; n < limit; n++) await reportIncident(db, { personId: staff, reporterRole: "staff", kind: "safety", report: `A broken step at the office, number ${n}.` }, new Date(), k);
    await expect(reportIncident(db, { personId: staff, reporterRole: "staff", kind: "safety", report: "One more broken step." }, new Date(), k)).rejects.toMatchObject({ code: "too_many" });

    await destroyPersonData(db, s);
    expect((await listIncidents(db, owner, k)).find((x) => x.id === id)).toMatchObject({ report: null, reporterName: null });
  });
});
