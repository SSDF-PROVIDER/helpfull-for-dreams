import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { CURRENT_DECLARATION } from "../declaration";
import { submitDraft } from "../claim-form";
import { claimFlags, isStudentFlagged } from "../fraud";
import { sourceBalances } from "../ledger";
import { decidePostCheckRecovery, postCheckOf, postCheckRole, recordPostCheck, runPostChecks, sampledForPostCheck, selectForPostCheck, sponsorPostChecks } from "../post-checks";
import { reviewClaim } from "../review";
import { approveRuleChange, currentRuleSet, proposeRuleChange } from "../settings";
import { withTransaction } from "../tx";
import { makeApprover } from "./approvers-helper";
import { paidAdvance } from "./bills-helper";
import { categoryWith, readyReimbursement, student } from "./claim-flow-helper";
import { hasDb, k, testPool } from "./helpers";
import { resumeIfPaused } from "./payments-helper";
import { makeStaff } from "./students-helper";

describe("which automatic approvals are checked (#55)", () => {
  it("none at 0%, all at 100%, about the share in between, and always the same for one claim", () => {
    const ids = Array.from({ length: 20_000 }, () => randomUUID());
    expect(ids.filter((id) => sampledForPostCheck(id, 0))).toHaveLength(0);
    expect(ids.filter((id) => sampledForPostCheck(id, 100))).toHaveLength(ids.length);
    const share = ids.filter((id) => sampledForPostCheck(id, 5)).length / ids.length;
    expect(share).toBeGreaterThan(0.04);
    expect(share).toBeLessThan(0.06);
    for (const id of ids.slice(0, 50)) expect(sampledForPostCheck(id, 5)).toBe(sampledForPostCheck(id, 5));
  });
});

describe.skipIf(!hasDb)("post-check of automatic approvals (#55)", () => {
  const db = testPool();
  // Approvers other files left behind would share the round-robin: they are paused, so each test has only its own.
  const pauseApprovers = () => db.query("UPDATE approvers SET status = 'paused', pause_reason = 'set aside by a test' WHERE status = 'active'");
  beforeEach(async () => { await resumeIfPaused(db); await pauseApprovers(); });
  afterAll(async () => { await resumeIfPaused(db); await db.end(); });
  const inbox = async (person: string, template: string) => (await db.query("SELECT 1 FROM notifications WHERE person_id = $1 AND template = $2", [person, template])).rows.length;
  const approver = (personId: string) => ({ personId, roles: ["approver"] });
  const sponsor = (personId: string) => ({ personId, roles: ["sponsor"] });

  /** A reimbursement within Typical with its bill: approved automatically. */
  async function autoClaim() {
    const s = await student(db);
    const cat = await categoryWith(db, { minRupees: 500, typicalRupees: 1500, maxRupees: 500_000 });
    const view = await readyReimbursement(db, s, cat, 1000);
    const claim = await submitDraft(db, { claimId: view.claim.id, studentPersonId: s, declarationVersion: CURRENT_DECLARATION, accepted: true }, new Date(), k);
    const auto = (await db.query("SELECT 1 FROM claim_events WHERE claim_id = $1 AND to_status = 'auto_approved'", [claim.id])).rows.length;
    expect(auto).toBe(1);
    return { ...claim, studentPersonId: s };
  }
  const choose = (claimId: string) => withTransaction(db, (x) => selectForPostCheck(x, claimId, new Date(), k));

  it("routing chooses automatic approvals at the rule's share: all at 100%, none at 0%; a chosen one goes to an approver", async () => {
    const [a, b] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")];
    const before = (await currentRuleSet(db)).values.post_check_sample_pct;
    const change = async (pct: number) => approveRuleChange(db, { id: await proposeRuleChange(db, { proposedBy: a, changes: { post_check_sample_pct: pct }, reason: "test" }, new Date(), k), approvedBy: b }, new Date(), k);
    try {
      await change(100);
      const ap = await makeApprover(db);
      const chosen = await autoClaim();
      expect(await postCheckOf(db, chosen.id)).toMatchObject({ holder: ap, outcome: null });
      expect(await inbox(ap, "post_check.assigned")).toBe(1);
      await change(0);
      expect(await postCheckOf(db, (await autoClaim()).id)).toBeNull();
    } finally {
      await change(before);
    }
  });

  it("post-checks take turns among the approvers, without touching whose turn it is for claims", async () => {
    const [x, y] = [await makeApprover(db), await makeApprover(db)];
    const stamp = async () => (await db.query<{ t: Date | null }>("SELECT max(last_assigned_at) AS t FROM approvers WHERE person_id = ANY($1)", [[x, y]])).rows[0]!.t;
    const before = await stamp();
    const holders = [];
    for (let n = 0; n < 4; n++) { const c = await autoClaim(); await choose(c.id); holders.push((await postCheckOf(db, c.id))!.holder); }
    expect(new Set(holders.slice(0, 2))).toEqual(new Set([x, y]));
    expect(holders.slice(2)).toEqual(holders.slice(0, 2));
    expect(await stamp()).toEqual(before);
  });

  it("only the holder opens the claim; passed is recorded and nothing else changes; a result stands", async () => {
    const ap = await makeApprover(db);
    const c = await autoClaim();
    await choose(c.id);
    expect(await postCheckOf(db, c.id)).toMatchObject({ holder: ap });
    expect((await reviewClaim(db, { claimId: c.id, ...approver(ap) }, new Date(), {}, k)).as).toBe("approver");
    const other = await makeApprover(db);
    await expect(reviewClaim(db, { claimId: c.id, ...approver(other) }, new Date(), {}, k)).rejects.toMatchObject({ code: "not_found" });
    await expect(recordPostCheck(db, { claimId: c.id, ...approver(other), outcome: "passed" })).rejects.toMatchObject({ code: "not_found" });
    // A sponsor may not do one an approver holds.
    expect(await postCheckRole(db, c.id, sponsor(await makeStaff(db, "sponsor")))).toBeNull();

    expect(await recordPostCheck(db, { claimId: c.id, ...approver(ap), outcome: "passed" }, new Date(), k)).toMatchObject({ outcome: "passed", checkedBy: ap, checkedRole: "approver" });
    expect(await isStudentFlagged(db, c.studentPersonId)).toBe(false);
    expect(await claimFlags(db, c.id)).toEqual([]);
    await expect(recordPostCheck(db, { claimId: c.id, ...approver(ap), outcome: "failed", note: "changed my mind" })).rejects.toMatchObject({ code: "already_checked" });
    await expect(db.query("UPDATE post_checks SET outcome = 'failed', note = 'x y z' WHERE claim_id = $1", [c.id])).rejects.toThrow(/stands once given/);
    // Once checked, the claim is no longer theirs to open.
    await expect(reviewClaim(db, { claimId: c.id, ...approver(ap) }, new Date(), {}, k)).rejects.toMatchObject({ code: "not_found" });
  });

  it("with no approver free the sponsors are told and may do it; the job gives it to an approver once one is free, and takes it back if they are paused", async () => {
    const sp = await makeStaff(db, "sponsor");
    const c = await autoClaim();
    await choose(c.id);
    expect(await postCheckOf(db, c.id)).toMatchObject({ holder: null });
    expect(await inbox(sp, "post_check.no_approver")).toBe(1);
    expect(await postCheckRole(db, c.id, sponsor(sp))).toBe("sponsor");
    expect((await sponsorPostChecks(db)).toCheck.map((x) => x.claimId)).toContain(c.id);

    const ap = await makeApprover(db);
    await runPostChecks(db, new Date(), k);
    expect(await postCheckOf(db, c.id)).toMatchObject({ holder: ap });
    expect(await postCheckRole(db, c.id, sponsor(sp))).toBeNull();

    // A conflict recorded with the student takes it back too.
    await db.query("INSERT INTO approver_conflicts (approver_person_id, student_person_id, reason, added_by, added_at) VALUES ($1,$2,'neighbour',$3,now())", [ap, c.studentPersonId, sp]);
    await runPostChecks(db, new Date(), k);
    expect(await postCheckOf(db, c.id)).toMatchObject({ holder: null });
    const ap2 = await makeApprover(db);
    await runPostChecks(db, new Date(), k);
    expect(await postCheckOf(db, c.id)).toMatchObject({ holder: ap2 });

    await pauseApprovers();
    await runPostChecks(db, new Date(), k);
    expect(await postCheckOf(db, c.id)).toMatchObject({ holder: null });
    expect(await recordPostCheck(db, { claimId: c.id, ...sponsor(sp), outcome: "passed" }, new Date(), k)).toMatchObject({ checkedRole: "sponsor" });
  });

  it("a failure needs a note, flags the claim and the student, and the sponsors decide recovery once, up to what was paid", async () => {
    const ap = await makeApprover(db);
    const sp = await makeStaff(db, "sponsor");
    const a = await paidAdvance(db, { amountRupees: 2000 });
    await choose(a.claim.id);
    expect(await postCheckOf(db, a.claim.id)).toMatchObject({ holder: ap });

    await expect(recordPostCheck(db, { claimId: a.claim.id, ...approver(ap), outcome: "failed" })).rejects.toMatchObject({ code: "invalid" });
    await recordPostCheck(db, { claimId: a.claim.id, ...approver(ap), outcome: "failed", note: "The bill is for a phone, not books" }, new Date(), k);
    expect((await claimFlags(db, a.claim.id)).map((f) => [f.kind, f.detail])).toEqual([["failed_post_check", "Failed its post-check: The bill is for a phone, not books"]]);
    expect(await isStudentFlagged(db, a.s.personId)).toBe(true);
    expect(await inbox(sp, "post_check.failed")).toBe(1);

    const paid = (await sourceBalances(db, "claim", a.claim.id)).paid_to_students ?? 0;
    expect(paid).toBeGreaterThan(0);
    expect((await sponsorPostChecks(db)).toDecide.find((x) => x.claimId === a.claim.id)).toMatchObject({ paidPaise: paid });
    await expect(decidePostCheckRecovery(db, { claimId: a.claim.id, sponsorPersonId: sp, method: "deduct", amountPaise: paid + 1 })).rejects.toMatchObject({ code: "too_much" });
    const half = Math.floor(paid / 2);
    expect(await decidePostCheckRecovery(db, { claimId: a.claim.id, sponsorPersonId: sp, method: "deduct", amountPaise: half }, new Date(), k)).toMatchObject({ recovery: "deduct", recoveryPaise: half });
    expect((await sourceBalances(db, "claim", a.claim.id)).paid_to_students).toBe(paid - half);
    expect((await db.query("SELECT 1 FROM student_deductions WHERE claim_id = $1 AND amount_paise = $2", [a.claim.id, half])).rows).toHaveLength(1);
    expect(await inbox(a.s.personId, "post_check.deducted")).toBe(1);
    await expect(decidePostCheckRecovery(db, { claimId: a.claim.id, sponsorPersonId: sp, method: "none" })).rejects.toMatchObject({ code: "already_decided" });
    expect((await sponsorPostChecks(db)).toDecide.map((x) => x.claimId)).not.toContain(a.claim.id);
  });

  it("before anything is paid only 'recover nothing' can be decided; a passed check needs no decision", async () => {
    const ap = await makeApprover(db);
    const sp = await makeStaff(db, "sponsor");
    const c = await autoClaim();
    await choose(c.id);
    await expect(decidePostCheckRecovery(db, { claimId: c.id, sponsorPersonId: sp, method: "none" })).rejects.toMatchObject({ code: "not_failed" });
    await recordPostCheck(db, { claimId: c.id, ...approver(ap), outcome: "failed", note: "Not a study expense" }, new Date(), k);
    await expect(decidePostCheckRecovery(db, { claimId: c.id, sponsorPersonId: sp, method: "return" })).rejects.toMatchObject({ code: "not_paid" });
    expect(await decidePostCheckRecovery(db, { claimId: c.id, sponsorPersonId: sp, method: "none" }, new Date(), k)).toMatchObject({ recovery: "none", recoveryPaise: null });
  });
});
