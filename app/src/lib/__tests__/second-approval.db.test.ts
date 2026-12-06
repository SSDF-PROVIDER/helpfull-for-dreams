import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { runAssignment } from "../assignment";
import { getClaim } from "../claims";
import { rupees } from "../money";
import { decideClaim, reviewClaim, sponsorQueue } from "../review";
import type { Decision } from "../review";
import { latestRouting } from "../routing";
import { currentRuleSet } from "../settings";
import { makeApprover } from "./approvers-helper";
import { categoryWith, student, submittedClaim } from "./claim-flow-helper";
import { hasDb, k, testPool } from "./helpers";
import { makeStaff } from "./students-helper";

describe.skipIf(!hasDb)("second approval and sponsor fall-back (#50)", () => {
  const db = testPool();
  afterAll(() => db.end());
  // Approvers other files left behind would share the round-robin: they are paused, so each test has only its own.
  beforeEach(() => db.query("UPDATE approvers SET status = 'paused', pause_reason = 'set aside by a test' WHERE status = 'active'"));
  const as = (role: "approver" | "sponsor") => (personId: string) => ({ personId, roles: [role] });
  const approver = as("approver"), sponsor = as("sponsor");
  const decide = (claimId: string, who: { personId: string; roles: string[] }, decision: Decision) => decideClaim(db, { claimId, ...who, decision }, new Date(), k);
  const assignee = async (id: string) => (await db.query<{ a: string | null }>("SELECT assigned_approver_id AS a FROM claims WHERE id = $1", [id])).rows[0]!.a;
  const status = async (id: string) => (await getClaim(db, id))!.status;
  const inbox = async (person: string, template: string) => (await db.query<{ vars: Record<string, string> }>("SELECT vars FROM notifications WHERE person_id = $1 AND template = $2", [person, template])).rows;
  /** Rupees just over the second-approval threshold in force. */
  const overThreshold = async () => (await currentRuleSet(db)).values.two_approver_threshold_paise / 100 + 1000;
  const big = { limitRupees: 90_000, capRupees: 500_000 };
  const claim = async (rupeesAsked: number) => submittedClaim(db, await student(db), await categoryWith(db), "advance", rupeesAsked);

  it("over the threshold a different approver gives the second approval; the first cannot", async () => {
    const amount = await overThreshold();
    const a = await makeApprover(db, big);
    const c = await claim(amount);
    expect(await assignee(c.id)).toBe(a);
    const b = await makeApprover(db, big);
    expect(await decide(c.id, approver(a), { kind: "approve" })).toMatchObject({ status: "awaiting_second_approval" });
    expect(await assignee(c.id)).toBe(b); // given to the other approver at once
    expect(await inbox(b, "claim.second_approval")).toHaveLength(1);
    await expect(decide(c.id, approver(a), { kind: "approve" })).rejects.toMatchObject({ code: "not_found" });
    await expect(decide(c.id, approver(b), { kind: "approve_part", amountPaise: rupees(100), note: "less" })).rejects.toMatchObject({ code: "invalid" });
    const r = await decide(c.id, approver(b), { kind: "approve" });
    expect(r).toMatchObject({ status: "approved", amountApprovedPaise: rupees(amount) });
    expect(await status(c.id)).toBe(r.funded);
    expect(await inbox(c.studentPersonId, "claim.approved")).toHaveLength(1);
  });

  it("the same person never gives both approvals, even if the claim reaches them again", async () => {
    const a = await makeApprover(db, big);
    const c = await claim(await overThreshold());
    await decide(c.id, approver(a), { kind: "approve" }); // nobody else: it waits unassigned
    expect(await assignee(c.id)).toBeNull();
    await db.query("UPDATE claims SET assigned_approver_id = $2, assigned_at = now() WHERE id = $1", [c.id, a]); // forced back to them
    await expect(decide(c.id, approver(a), { kind: "approve" })).rejects.toMatchObject({ code: "same_person", status: 403 });
    expect(await status(c.id)).toBe("awaiting_second_approval");
  });

  it("no other approver free: the sponsors are told and one who did not approve first gives it", async () => {
    const a = await makeApprover(db, big);
    const s = await makeStaff(db, "sponsor");
    const c = await claim(await overThreshold());
    await decide(c.id, approver(a), { kind: "approve" });
    await runAssignment(db, new Date(), k, { claimIds: [c.id] });
    await runAssignment(db, new Date(), k, { claimIds: [c.id] });
    expect(await inbox(s, "claim.second_no_approver")).toHaveLength(1); // once
    expect((await sponsorQueue(db, s)).map((x) => x.id)).toContain(c.id);
    expect((await reviewClaim(db, { claimId: c.id, ...sponsor(s) }, new Date(), {}, k)).as).toBe("sponsor");
    expect(await decide(c.id, sponsor(s), { kind: "approve" })).toMatchObject({ status: "approved" });
  });

  it("a claim no approver could take: a sponsor decides, and their approval needs a second sponsor or an approver", async () => {
    const [s1, s2] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")];
    const c = await claim(500);
    await runAssignment(db, new Date(), k, { claimIds: [c.id] });
    expect(await latestRouting(db, c.id)).toMatchObject({ route: "sponsor", reasons: ["no_approver"] });
    expect((await sponsorQueue(db, s1)).map((x) => x.id)).toContain(c.id);
    expect(await decide(c.id, sponsor(s1), { kind: "approve" })).toMatchObject({ status: "awaiting_second_approval", amountApprovedPaise: rupees(500) });
    await expect(decide(c.id, sponsor(s1), { kind: "approve" })).rejects.toMatchObject({ code: "not_found" }); // not theirs to give twice
    expect((await sponsorQueue(db, s1)).map((x) => x.id)).not.toContain(c.id);
    expect(await decide(c.id, sponsor(s2), { kind: "approve" })).toMatchObject({ status: "approved" });
  });

  it("a sponsor's approval can be given its second approval by an approver, who is assigned it", async () => {
    const s = await makeStaff(db, "sponsor");
    const c = await claim(500);
    await runAssignment(db, new Date(), k, { claimIds: [c.id] }); // nobody free: to the sponsors
    await decide(c.id, sponsor(s), { kind: "approve" });
    const ap = await makeApprover(db);
    await runAssignment(db, new Date(), k, { claimIds: [c.id] });
    expect(await assignee(c.id)).toBe(ap);
    expect(await decide(c.id, approver(ap), { kind: "approve" })).toMatchObject({ status: "approved" });
  });

  it("a part approved over the threshold goes to the student only after the second approval; the second may reject instead", async () => {
    const amount = await overThreshold();
    const [a, b] = [await makeApprover(db, big), await makeApprover(db, big)];
    const c = await claim(amount + 500);
    const first = (await assignee(c.id))!, other = first === a ? b : a;
    expect(await decide(c.id, approver(first), { kind: "approve_part", amountPaise: rupees(amount), note: "the hostel deposit is not covered" }))
      .toEqual({ status: "awaiting_second_approval", amountApprovedPaise: rupees(amount) });
    expect(await inbox(c.studentPersonId, "claim.partly_approved")).toHaveLength(0);
    expect(await decide(c.id, approver(other), { kind: "approve" })).toEqual({ status: "partly_approved", amountApprovedPaise: rupees(amount) });
    expect((await inbox(c.studentPersonId, "claim.partly_approved"))[0]!.vars).toMatchObject({ reason: "the hostel deposit is not covered" });

    const d = await claim(amount);
    const f = (await assignee(d.id))!;
    await decide(d.id, approver(f), { kind: "approve" });
    const second = (await assignee(d.id))!;
    expect(await decide(d.id, approver(second), { kind: "reject", reason: "documents", note: "The quotation is not from the college" })).toMatchObject({ status: "rejected" });
  });

  it("a sponsor cannot declare a conflict of interest, and never sees a claim an approver holds", async () => {
    const ap = await makeApprover(db);
    const s = await makeStaff(db, "sponsor");
    const c = await claim(500);
    expect(await assignee(c.id)).toBe(ap);
    await expect(reviewClaim(db, { claimId: c.id, ...sponsor(s) }, new Date(), {}, k)).rejects.toMatchObject({ code: "not_found" });
    expect((await sponsorQueue(db, s)).map((x) => x.id)).not.toContain(c.id);
  });
});
