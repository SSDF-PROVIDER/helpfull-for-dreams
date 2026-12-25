import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { PAGE_SIZE, allClaims, approverHistory, approverPastClaim } from "../claim-lists";
import { decideClaim } from "../review";
import { makeApprover } from "./approvers-helper";
import { categoryWith, student, submittedClaim } from "./claim-flow-helper";
import { draftClaim } from "./claims-helper";
import { hasDb, k, testPool } from "./helpers";

describe.skipIf(!hasDb)("all claims for sponsors, and an approver's own history", () => {
  const db = testPool();
  afterAll(() => db.end());
  // Each test's approver must be the only active one, so the round-robin gives the claim to them.
  beforeEach(() => db.query("UPDATE approvers SET status = 'paused', pause_reason = 'set aside by a test' WHERE status = 'active'"));
  // One category of each kind for the file: every new category makes two sponsors.
  let normal: Promise<string> | undefined, health: Promise<string> | undefined;
  const normalCat = () => (normal ??= categoryWith(db));
  const healthCat = () => (health ??= categoryWith(db, { health: true }));
  const claimIn = async (cat: string) => submittedClaim(db, await student(db), cat, "advance", 500);
  const ids = (rows: { id: string }[]) => rows.map((r) => r.id);
  const pause = (person: string) => db.query("UPDATE approvers SET status = 'paused', pause_reason = 'test' WHERE person_id = $1", [person]);
  const resume = (person: string) => db.query("UPDATE approvers SET status = 'active', pause_reason = NULL WHERE person_id = $1", [person]);
  // Three approvers for the file, made once (each makes two sponsors, and other files write to every sponsor); a test resumes the one it needs.
  let made: Promise<{ a: string; b: string; h: string }> | undefined;
  const approvers = () => (made ??= (async () => {
    const all = { a: await makeApprover(db), b: await makeApprover(db), h: await makeApprover(db, { healthCleared: true }) };
    for (const p of Object.values(all)) await pause(p);
    return all;
  })());
  const only = async (person: string) => { await resume(person); return person; };

  it("an approver's history keeps a claim after they decide it, and never shows another approver's claim", async () => {
    const { a: ap, b: other } = await approvers();
    await only(ap);
    const mine = await claimIn(await normalCat());
    await pause(ap);
    await only(other);
    const theirs = await claimIn(await normalCat());
    expect(ids(await approverHistory(db, ap))).toContain(mine.id);
    expect(ids(await approverHistory(db, ap))).not.toContain(theirs.id);

    await resume(ap);
    await decideClaim(db, { claimId: mine.id, personId: ap, roles: ["approver"], decision: { kind: "reject", reason: "other", note: "not covered by this fund" } }, new Date(), k); // a rejection takes no money from the shared fund
    expect(ids(await approverHistory(db, ap))).toContain(mine.id); // the assignment ended; it is still theirs to look back on
    expect(ids(await approverHistory(db, other))).toContain(theirs.id);
    expect(ids(await approverHistory(db, other))).not.toContain(mine.id);
  });

  it("opening a past claim shows what was asked and what happened, is logged, and is refused for a claim they never handled", async () => {
    const { a, b } = await approvers();
    const ap = await only(a);
    const c = await claimIn(await normalCat());
    await decideClaim(db, { claimId: c.id, personId: ap, roles: ["approver"], decision: { kind: "reject", reason: "other", note: "not covered by this fund" } }, new Date(), k);

    const v = (await approverPastClaim(db, { personId: ap, claimId: c.id }, {}, k))!;
    expect(v.claim).toMatchObject({ ref: c.ref, status: "rejected", amountRequestedPaise: 50_000 });
    expect(v.request.purpose).toBe("Test claim");
    expect(v.timeline.at(-1)).toMatchObject({ by: "approver", reason: expect.stringContaining("not covered by this fund") });
    expect((await db.query("SELECT 1 FROM audit_events WHERE actor_person_id = $1 AND action = 'view' AND subject_person_id = $2", [ap, c.studentPersonId])).rows).toHaveLength(1);

    expect(await approverPastClaim(db, { personId: b, claimId: c.id }, {}, k)).toBeNull();
  });

  it("a health claim drops out of the history while the approver is not health-cleared", async () => {
    const ap = await only((await approvers()).h);
    const c = await claimIn(await healthCat());
    expect(ids(await approverHistory(db, ap))).toContain(c.id);
    await db.query("UPDATE approvers SET health_cleared = false WHERE person_id = $1", [ap]);
    expect(ids(await approverHistory(db, ap))).not.toContain(c.id);
    expect(await approverPastClaim(db, { personId: ap, claimId: c.id }, {}, k)).toBeNull();
    await db.query("UPDATE approvers SET health_cleared = true WHERE person_id = $1", [ap]);
  });

  it("all claims lists submitted claims newest first, filters by status, and leaves drafts out", async () => {
    await only((await approvers()).a);
    const c = await claimIn(await normalCat());
    const draft = await draftClaim(db);
    const first = await allClaims(db);
    expect(first.rows.length).toBeLessThanOrEqual(PAGE_SIZE);
    const times = first.rows.map((r) => r.submittedAt!.getTime());
    expect(times).toEqual([...times].sort((x, y) => y - x)); // newest first (other files add claims too, so ours need not be on top)
    expect(ids(first.rows)).not.toContain(draft.id);
    expect(first.rows.every((r) => r.status !== "draft")).toBe(true);
    const waiting = await allClaims(db, { status: "awaiting_approver" });
    expect(ids(waiting.rows)).toContain(c.id);
    expect(waiting.rows.every((r) => r.status === "awaiting_approver")).toBe(true);
    expect(ids((await allClaims(db, { status: "paid" })).rows)).not.toContain(c.id);
  });
});
