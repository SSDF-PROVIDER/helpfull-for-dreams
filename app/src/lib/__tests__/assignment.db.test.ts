import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { approveApproverDeactivation, proposeApproverDeactivation } from "../approvers";
import { addWorkingHours, assignClaim, runAssignment, sendDailySummaries } from "../assignment";
import { saveDraft, submitDraft } from "../claim-form";
import { moveClaim } from "../claims";
import { CURRENT_DECLARATION } from "../declaration";
import { latestRouting } from "../routing";
import { DAY_MS, HOUR_MS } from "../time";
import { withTransaction } from "../tx";
import { makeApprover } from "./approvers-helper";
import { categoryWith, draftInput, student, submittedClaim } from "./claim-flow-helper";
import { hasDb, k, testPool } from "./helpers";
import { makeStaff } from "./students-helper";

/** India time as written, e.g. "2026-12-04T17:00" (a Friday). */
const ist = (s: string) => new Date(`${s}:00+05:30`);

describe("working hours (Monday to Saturday, 9 AM to 6 PM India time)", () => {
  it("counts only working time", () => {
    expect(addWorkingHours(ist("2026-12-04T10:00"), 8)).toEqual(ist("2026-12-04T18:00")); // Friday, within the day
    expect(addWorkingHours(ist("2026-12-04T17:00"), 8)).toEqual(ist("2026-12-05T16:00")); // Friday evening runs into Saturday
    expect(addWorkingHours(ist("2026-12-05T17:00"), 8)).toEqual(ist("2026-12-07T16:00")); // Saturday evening skips Sunday
    expect(addWorkingHours(ist("2026-12-06T11:00"), 8)).toEqual(ist("2026-12-07T17:00")); // Sunday starts Monday morning
    expect(addWorkingHours(ist("2026-12-07T06:30"), 8)).toEqual(ist("2026-12-07T17:00")); // before opening
    expect(addWorkingHours(ist("2026-12-07T20:00"), 8)).toEqual(ist("2026-12-08T17:00")); // after closing
  });
});

describe.skipIf(!hasDb)("assignment engine and response times (#48)", () => {
  const db = testPool();
  afterAll(() => db.end());
  // Approvers other files left behind would take part in the round-robin: they are paused, so each test has only its own.
  beforeEach(() => db.query("UPDATE approvers SET status = 'paused', pause_reason = 'set aside by a test' WHERE status = 'active'"));
  const assignee = async (claimId: string) => (await db.query<{ a: string | null }>("SELECT assigned_approver_id AS a FROM claims WHERE id = $1", [claimId])).rows[0]!.a;
  const inbox = async (person: string, template: string) => (await db.query("SELECT 1 FROM notifications WHERE person_id = $1 AND template = $2", [person, template])).rows.length;
  const assignments = async (claimId: string) =>
    (await db.query<{ approver_person_id: string; end_reason: string | null }>("SELECT approver_person_id, end_reason FROM claim_assignments WHERE claim_id = $1 ORDER BY id", [claimId])).rows;
  /** An advance above the category's Min: routed to an approver (and assigned at once). */
  const advance = async (cat: string, rupees = 500) => submittedClaim(db, await student(db), cat, "advance", rupees);

  it("round-robin among eligible approvers: the one given a claim longest ago is next; each is told", async () => {
    const cat = await categoryWith(db);
    const [a, b] = [await makeApprover(db), await makeApprover(db)];
    const c1 = await advance(cat), c2 = await advance(cat), c3 = await advance(cat);
    expect([await assignee(c1.id), await assignee(c2.id), await assignee(c3.id)]).toEqual([a, b, a]);
    expect(await inbox(a, "claim.assigned")).toBe(2);
    expect(await inbox(b, "claim.assigned")).toBe(1);
    expect(await assignments(c1.id)).toEqual([{ approver_person_id: a, end_reason: null }]);
  });

  it("only an approver whose limit covers the amount gets it, and a health claim only reaches health-cleared approvers", async () => {
    await db.query("UPDATE approvers SET health_cleared = false WHERE health_cleared AND status <> 'deactivated'");
    const small = await makeApprover(db, { limitRupees: 1000 });
    const big = await makeApprover(db, { limitRupees: 50_000 });
    const cleared = await makeApprover(db, { limitRupees: 50_000, healthCleared: true });
    const cat = await categoryWith(db), health = await categoryWith(db, { health: true });
    const large = await advance(cat, 5000);
    expect([big, cleared]).toContain(await assignee(large.id));
    for (let i = 0; i < 3; i++) expect(await assignee((await advance(health, 500)).id)).toBe(cleared);
    expect(await assignee((await advance(cat, 500)).id)).not.toBeNull();
    void small;
  });

  it("nobody eligible: the claim goes to the sponsors, who are told", async () => {
    const sponsor = await makeStaff(db, "sponsor");
    const c = await advance(await categoryWith(db));
    expect(await assignee(c.id)).toBeNull();
    expect(await latestRouting(db, c.id)).toMatchObject({ route: "approver" }); // the job decides the fall-back
    expect(await runAssignment(db, new Date(), k, { claimIds: [c.id] })).toMatchObject({ toSponsors: 1 });
    expect(await latestRouting(db, c.id)).toMatchObject({ route: "sponsor", reasons: ["no_approver"] });
    expect(await inbox(sponsor, "claim.no_approver")).toBe(1);
  });

  it("past 3 days the claim goes to an approver who has not had it, and the sponsors are alerted; near the end the approver is reminded", async () => {
    const cat = await categoryWith(db);
    const [a, b] = [await makeApprover(db), await makeApprover(db)];
    const sponsor = await makeStaff(db, "sponsor");
    const c = await advance(cat);
    const first = (await assignee(c.id))!;
    const second = first === a ? b : a;
    const due = (await db.query<{ due_at: Date }>("SELECT due_at FROM claim_assignments WHERE claim_id = $1", [c.id])).rows[0]!.due_at;
    const assignedAt = (await db.query<{ assigned_at: Date }>("SELECT assigned_at FROM claim_assignments WHERE claim_id = $1", [c.id])).rows[0]!.assigned_at;
    expect(due.getTime() - assignedAt.getTime()).toBe(3 * DAY_MS);

    const only = { claimIds: [c.id] };
    await runAssignment(db, new Date(due.getTime() - 25 * HOUR_MS), k, only);
    expect(await inbox(first, "claim.response_time_near")).toBe(0);
    await runAssignment(db, new Date(due.getTime() - 12 * HOUR_MS), k, only);
    await runAssignment(db, new Date(due.getTime() - 11 * HOUR_MS), k, only);
    expect(await inbox(first, "claim.response_time_near")).toBe(1);

    await runAssignment(db, due, k, only);
    expect(await assignee(c.id)).toBe(second);
    expect(await inbox(sponsor, "claim.response_time_passed")).toBe(1);
    expect(await assignments(c.id)).toEqual([{ approver_person_id: first, end_reason: "response_time" }, { approver_person_id: second, end_reason: null }]);

    // The second one is late too, and nobody else may have it: the sponsors decide.
    await runAssignment(db, new Date(due.getTime() + 3 * DAY_MS + 1000), k, only);
    expect(await assignee(c.id)).toBeNull();
    expect(await latestRouting(db, c.id)).toMatchObject({ route: "sponsor", reasons: ["no_approver"] });
  });

  it("an Emergency has 8 working hours and every eligible approver is told", async () => {
    const [a, b] = [await makeApprover(db), await makeApprover(db)];
    const cat = await categoryWith(db, { emergency: true }), who = await student(db);
    const view = await saveDraft(db, { studentPersonId: who, categoryId: cat, claimType: "advance", ...draftInput("advance", 500, new Date()), emergencyKind: "medical" }, new Date(), k);
    const c = await submitDraft(db, { claimId: view.claim.id, studentPersonId: who, declarationVersion: CURRENT_DECLARATION, accepted: true }, new Date(), k);
    const row = (await db.query<{ assigned_at: Date; due_at: Date }>("SELECT assigned_at, due_at FROM claim_assignments WHERE claim_id = $1", [c.id])).rows[0]!;
    expect(row.due_at).toEqual(addWorkingHours(row.assigned_at, 8));
    expect([await inbox(a, "emergency.claim_to_approvers"), await inbox(b, "emergency.claim_to_approvers")]).toEqual([1, 1]);
    expect(await inbox((await assignee(c.id))!, "claim.assigned")).toBe(1); // the one it is given is told it is theirs
  });

  it("a decision ends the assignment; a reply to a request for information keeps the approver and restarts the time", async () => {
    const ap = await makeApprover(db);
    const cat = await categoryWith(db);
    const decided = await advance(cat);
    await moveClaim(db, { claimId: decided.id, to: "approved", actor: { kind: "staff", personId: ap, role: "approver" } }, new Date(), k);
    expect(await assignments(decided.id)).toEqual([{ approver_person_id: ap, end_reason: "decided" }]);
    expect(await assignee(decided.id)).toBeNull();

    const second = await advance(cat);
    await moveClaim(db, { claimId: second.id, to: "awaiting_second_approval", actor: { kind: "staff", personId: ap, role: "approver" } }, new Date(), k);
    expect(await assignments(second.id)).toEqual([{ approver_person_id: ap, end_reason: "decided" }]);

    const asked = await advance(cat);
    const before = (await db.query<{ due_at: Date }>("SELECT due_at FROM claim_assignments WHERE claim_id = $1", [asked.id])).rows[0]!.due_at;
    await moveClaim(db, { claimId: asked.id, to: "info_requested", actor: { kind: "staff", personId: ap, role: "approver" } }, new Date(), k);
    const later = new Date(Date.now() + 2 * DAY_MS);
    await moveClaim(db, { claimId: asked.id, to: "awaiting_approver", actor: { kind: "student", personId: asked.studentPersonId } }, later, k);
    expect(await assignee(asked.id)).toBe(ap);
    const after = (await db.query<{ due_at: Date }>("SELECT due_at FROM claim_assignments WHERE claim_id = $1", [asked.id])).rows[0]!.due_at;
    expect(after.getTime()).toBe(later.getTime() + 3 * DAY_MS);
    expect(after > before).toBe(true);
  });

  it("deactivating an approver redistributes their queue to the others (#46)", async () => {
    const [s1, s2] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")];
    const leaving = await makeApprover(db);
    const cat = await categoryWith(db);
    const c = await advance(cat);
    expect(await assignee(c.id)).toBe(leaving);
    const staying = await makeApprover(db);
    const id = await proposeApproverDeactivation(db, { sponsorPersonId: s1, approverPersonId: leaving, reason: "moved abroad" }, new Date(), k);
    await approveApproverDeactivation(db, { id, approvedBy: s2 }, new Date(), k);
    expect(await assignee(c.id)).toBeNull();
    await runAssignment(db, new Date(), k, { claimIds: [c.id] });
    expect(await assignee(c.id)).toBe(staying);
    expect(await assignments(c.id)).toEqual([{ approver_person_id: leaving, end_reason: "unavailable" }, { approver_person_id: staying, end_reason: null }]);
  });

  it("a claim already assigned, or routed to a sponsor, is left alone; each approver with a queue gets a daily summary", async () => {
    const ap = await makeApprover(db);
    const c = await advance(await categoryWith(db));
    expect(await withTransaction(db, (x) => assignClaim(x, c.id, new Date(), k))).toEqual({ to: "none" });
    await sendDailySummaries(db, new Date());
    await sendDailySummaries(db, new Date());
    expect(await inbox(ap, "approver.daily_summary")).toBe(1);
  });
});
