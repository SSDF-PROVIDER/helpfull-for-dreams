import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { appealClaim, appealState } from "../appeals";
import { runAssignment } from "../assignment";
import { getClaim } from "../claims";
import { decideClaim, sponsorQueue } from "../review";
import type { Decision } from "../review";
import { ruleSetVersion } from "../settings";
import { DAY_MS } from "../time";
import { makeApprover } from "./approvers-helper";
import { categoryWith, student, submittedClaim } from "./claim-flow-helper";
import { hasDb, k, testPool } from "./helpers";
import { makeStaff } from "./students-helper";

describe.skipIf(!hasDb)("appeals (#51)", () => {
  const db = testPool();
  afterAll(() => db.end());
  // Approvers other files left behind would share the round-robin: they are paused, so each test has only its own.
  beforeEach(() => db.query("UPDATE approvers SET status = 'paused', pause_reason = 'set aside by a test' WHERE status = 'active'"));
  const decide = (claimId: string, personId: string, role: "approver" | "sponsor", decision: Decision, now = new Date()) =>
    decideClaim(db, { claimId, personId, roles: [role], decision }, now, k);
  const assignee = async (id: string) => (await db.query<{ a: string | null }>("SELECT assigned_approver_id AS a FROM claims WHERE id = $1", [id])).rows[0]!.a;
  const reject: Decision = { kind: "reject", reason: "documents", note: "The bill is unreadable" };
  /** An advance assigned to `ap`, rejected by them. */
  const rejectedBy = async (ap: string) => {
    const c = await submittedClaim(db, await student(db), await categoryWith(db), "advance", 500);
    expect(await assignee(c.id)).toBe(ap);
    await decide(c.id, ap, "approver", reject);
    return (await getClaim(db, c.id))!;
  };
  const appeal = (c: { id: string; studentPersonId: string }, now = new Date()) => appealClaim(db, { claimId: c.id, studentPersonId: c.studentPersonId, reason: "Here is a clear copy of the bill" }, now, k);

  it("the appeal goes to a different approver, never the one who rejected it; their decision is final", async () => {
    const first = await makeApprover(db);
    const c = await rejectedBy(first);
    const other = await makeApprover(db);
    expect((await appeal(c)).status).toBe("appealed");
    expect(await assignee(c.id)).toBe(other);
    await expect(decide(c.id, first, "approver", { kind: "approve" })).rejects.toMatchObject({ code: "not_found" });
    expect(await decide(c.id, other, "approver", { ...reject, note: "Still not the bill for this purchase" })).toMatchObject({ status: "rejected" });
    // Final: no second appeal.
    expect(await appealState(db, (await getClaim(db, c.id))!, new Date())).toMatchObject({ canAppeal: false, why: "already_appealed" });
    await expect(appeal(c)).rejects.toMatchObject({ code: "already_appealed" });
  });

  it("even forced back to the original approver, they cannot decide the appeal", async () => {
    const first = await makeApprover(db);
    const c = await rejectedBy(first);
    await appeal(c);
    expect(await assignee(c.id)).toBeNull(); // nobody else is free
    await db.query("UPDATE claims SET assigned_approver_id = $2, assigned_at = now() WHERE id = $1", [c.id, first]);
    await expect(decide(c.id, first, "approver", { kind: "approve" })).rejects.toMatchObject({ code: "same_person", status: 403 });
  });

  it("only once, only within the appeal time, only the student's own rejected claim, and with a reason", async () => {
    const ap = await makeApprover(db);
    const c = await rejectedBy(ap);
    const days = (await ruleSetVersion(db, c.ruleVersion))!.values.appeal_window_days;
    const late = new Date(c.statusChangedAt.getTime() + (days + 2) * DAY_MS);
    await expect(appeal(c, late)).rejects.toMatchObject({ code: "window_closed" });
    await expect(appealClaim(db, { claimId: c.id, studentPersonId: await student(db), reason: "mine" }, new Date(), k)).rejects.toMatchObject({ code: "not_found" });
    await expect(appealClaim(db, { claimId: c.id, studentPersonId: c.studentPersonId, reason: " " }, new Date(), k)).rejects.toMatchObject({ code: "invalid" });
    const open = await submittedClaim(db, await student(db), await categoryWith(db), "advance", 500);
    await expect(appeal(open)).rejects.toMatchObject({ code: "not_rejected" });
    expect((await appeal(c, new Date(c.statusChangedAt.getTime() + DAY_MS))).status).toBe("appealed");
  });

  it("no other approver free: a sponsor who made no earlier decision decides it, and their approval still needs a second person", async () => {
    const first = await makeApprover(db);
    const s = await makeStaff(db, "sponsor");
    const c = await rejectedBy(first);
    await appeal(c);
    await runAssignment(db, new Date(), k, { claimIds: [c.id] });
    await runAssignment(db, new Date(), k, { claimIds: [c.id] });
    expect((await db.query("SELECT 1 FROM notifications WHERE person_id = $1 AND template = 'claim.appeal_no_approver'", [s])).rows).toHaveLength(1);
    expect((await sponsorQueue(db, s)).map((x) => x.id)).toContain(c.id);
    expect(await decide(c.id, s, "sponsor", { kind: "approve" })).toMatchObject({ status: "awaiting_second_approval" });
  });

  it("a sponsor who decided the claim before never decides its appeal", async () => {
    const [s1, s2] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")];
    const c = await submittedClaim(db, await student(db), await categoryWith(db), "advance", 500);
    await runAssignment(db, new Date(), k, { claimIds: [c.id] }); // nobody free: to the sponsors
    await decide(c.id, s1, "sponsor", reject);
    await appeal(c);
    expect((await sponsorQueue(db, s1)).map((x) => x.id)).not.toContain(c.id);
    await expect(decide(c.id, s1, "sponsor", { kind: "approve" })).rejects.toMatchObject({ code: "not_found" });
    expect((await sponsorQueue(db, s2)).map((x) => x.id)).toContain(c.id);
    expect(await decide(c.id, s2, "sponsor", reject)).toMatchObject({ status: "rejected" });
  });
});
