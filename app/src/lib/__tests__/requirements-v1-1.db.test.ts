import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { CategoryError, openState, proposeCategoryChange } from "../categories";
import { saveDraft } from "../claim-form";
import { CANCELLABLE } from "../claim-status";
import { getClaim, runClaimTimers } from "../claims";
import { DEFER_MAX_DAYS, decideClaim } from "../review";
import type { Decision } from "../review";
import { addIstDays, istDate, istDayRange } from "../time";
import { makeApprover } from "./approvers-helper";
import { categoryWith, draftInput, student, submittedClaim } from "./claim-flow-helper";
import { hasDb, k, testPool } from "./helpers";
import { makeStaff } from "./students-helper";

describe("category dates (requirements v1.1, FR-03)", () => {
  const at = new Date("2026-12-26T06:00:00Z"); // 26 December in India
  it("open between the two dates, both days included; Emergency always open", () => {
    expect(openState({ openFrom: null, openUntil: null, emergency: false }, at)).toEqual({ open: true });
    expect(openState({ openFrom: "2026-12-26", openUntil: "2026-12-26", emergency: false }, at)).toEqual({ open: true });
    expect(openState({ openFrom: "2026-12-27", openUntil: null, emergency: false }, at)).toMatchObject({ open: false, why: expect.stringContaining("from 2026-12-27") });
    expect(openState({ openFrom: null, openUntil: "2026-12-25", emergency: false }, at)).toMatchObject({ open: false, why: expect.stringContaining("after 2026-12-25") });
    expect(openState({ openFrom: "2027-01-01", openUntil: null, emergency: true }, at)).toEqual({ open: true });
  });
  it("a deferred claim can still be cancelled by the student", () => {
    expect(CANCELLABLE).toContain("deferred");
  });
});

describe.skipIf(!hasDb)("defer, the balance at each decision, and category dates (requirements v1.1)", () => {
  const db = testPool();
  afterAll(() => db.end());
  beforeEach(() => db.query("UPDATE approvers SET status = 'paused', pause_reason = 'set aside by a test' WHERE status = 'active'"));
  const decide = (claimId: string, ap: string, decision: Decision, now = new Date()) => decideClaim(db, { claimId, personId: ap, roles: ["approver"], decision }, now, k);
  const events = async (id: string) => (await db.query<{ to_status: string; reason: string | null; pool_free_paise: string | null }>(
    "SELECT to_status, reason, pool_free_paise FROM claim_events WHERE claim_id = $1 AND kind = 'status' ORDER BY id", [id])).rows;

  it("an approver defers a claim to a date: the student is told why, and on that date it comes back to the queue by itself", async () => {
    const ap = await makeApprover(db, { limitRupees: 5000 });
    const c = await submittedClaim(db, await student(db), await categoryWith(db), "advance", 500);
    const today = new Date();
    const until = istDate(addIstDays(today, 3));
    await expect(decide(c.id, ap, { kind: "defer", until: istDate(today), note: "funds are low this month" })).rejects.toMatchObject({ code: "invalid" });
    await expect(decide(c.id, ap, { kind: "defer", until: istDate(addIstDays(today, DEFER_MAX_DAYS + 2)), note: "funds are low this month" })).rejects.toMatchObject({ code: "invalid" });
    await expect(decide(c.id, ap, { kind: "defer", until, note: "" })).rejects.toMatchObject({ code: "invalid" });

    expect(await decide(c.id, ap, { kind: "defer", until, note: "funds are low this month" })).toEqual({ status: "deferred", amountApprovedPaise: null });
    const deferred = (await getClaim(db, c.id))!;
    expect(deferred.status).toBe("deferred");
    expect(deferred.timerDueAt).toEqual(istDayRange(until)!.from);
    expect(deferred.timerTo).toBe("awaiting_approver");
    const told = (await db.query<{ vars: Record<string, string> }>("SELECT vars FROM notifications WHERE person_id = $1 AND template = 'claim.deferred'", [c.studentPersonId])).rows;
    expect(told).toHaveLength(1);
    expect(told[0]!.vars).toMatchObject({ date: until, reason: "funds are low this month" });
    const deferEvent = (await events(c.id)).find((e) => e.to_status === "deferred")!;
    expect(deferEvent.reason).toBe(`until ${until}: funds are low this month`);
    expect(deferEvent.pool_free_paise).not.toBeNull(); // the money free in the pool when it was decided
    await expect(decide(c.id, ap, { kind: "approve" })).rejects.toMatchObject({ code: "not_found" }); // not decidable while deferred

    await runClaimTimers(db, istDayRange(until)!.from, k);
    expect((await getClaim(db, c.id))!.status).toBe("awaiting_approver");
    expect((await db.query("SELECT assigned_approver_id AS a FROM claims WHERE id = $1", [c.id])).rows[0].a).toBe(ap); // assigned again
    await decide(c.id, ap, { kind: "approve" }, istDayRange(until)!.from);
    const approved = (await events(c.id)).find((e) => e.to_status === "approved")!;
    expect(Number(approved.pool_free_paise)).toBeGreaterThanOrEqual(0);
    // A move that is not a decision saves no balance.
    expect((await events(c.id)).find((e) => e.to_status === "submitted")!.pool_free_paise).toBeNull();
  });

  it("a category outside its dates takes no new claim; on its last day it does; an Emergency category cannot have dates", async () => {
    const today = istDate(new Date());
    const later = await categoryWith(db, { openFrom: istDate(addIstDays(new Date(), 5)) });
    const over = await categoryWith(db, { openUntil: istDate(addIstDays(new Date(), -1)) });
    const lastDay = await categoryWith(db, { openFrom: today, openUntil: today });
    const s = await student(db);
    for (const categoryId of [later, over]) {
      await expect(saveDraft(db, { studentPersonId: s, categoryId, claimType: "advance", ...draftInput("advance", 500) }, new Date(), k)).rejects.toMatchObject({ code: "not_open" });
    }
    await expect(saveDraft(db, { studentPersonId: s, categoryId: lastDay, claimType: "advance", ...draftInput("advance", 500) }, new Date(), k)).resolves.toBeDefined();

    const sponsor = await makeStaff(db, "sponsor");
    const emergency = { name: "Emergency with dates", group: "Test", description: "", supportPeriod: "per_incident" as const, minPaise: 10_000, typicalPaise: 20_000, maxPaise: 50_000, claimTypes: ["reimbursement" as const], health: false, emergency: true, openUntil: today };
    await expect(proposeCategoryChange(db, { proposedBy: sponsor, op: "create", reason: "test", data: emergency }, new Date(), k)).rejects.toBeInstanceOf(CategoryError);
    await expect(proposeCategoryChange(db, { proposedBy: sponsor, op: "create", reason: "test", data: { ...emergency, emergency: false, openFrom: "2027-02-01", openUntil: "2027-01-01" } }, new Date(), k))
      .rejects.toMatchObject({ problems: ["the opening date must be on or before the closing date"] });
    await expect(db.query("UPDATE category_versions SET open_until = NULL WHERE category_id = $1", [over])).rejects.toThrow(/immutable/);
  });
});
