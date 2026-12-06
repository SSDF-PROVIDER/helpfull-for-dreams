import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import {
  addConflict, assertMayApprove, changeApprover, eligibleApprovers, getApprover, pauseApprover, pauseInactiveApprovers,
  proposeApprover, proposeApproverDeactivation, removeConflict, resumeApprover,
} from "../approvers";
import { moveClaim, submitClaim } from "../claims";
import { currentRuleSet } from "../settings";
import { approvePending } from "../staff-admin";
import { addIstDays, DAY_MS } from "../time";
import { makeApprover } from "./approvers-helper";
import { draftClaim } from "./claims-helper";
import { hasDb, k, testPool } from "./helpers";
import { Capture, makeStaff } from "./students-helper";

describe.skipIf(!hasDb)("approver management by sponsors (#46)", () => {
  const db = testPool();
  afterAll(() => db.end());
  const sponsors = async () => [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")] as const;
  /** Health clearance is limited to two people across the whole fund: clear what other files left. */
  const freeHealthSlots = () => db.query("UPDATE approvers SET health_cleared = false WHERE health_cleared AND status <> 'deactivated'");
  /** A claim the approver approves at `at`, for `rupees`. */
  async function approveAs(approver: string, rupees: number, at = new Date()) {
    const c = await draftClaim(db, { amountRupees: rupees, at });
    await submitClaim(db, { claimId: c.id, studentPersonId: c.student }, at, k);
    await moveClaim(db, { claimId: c.id, to: "awaiting_approver", actor: { kind: "system" } }, at, k);
    await moveClaim(db, { claimId: c.id, to: "approved", actor: { kind: "staff", personId: approver, role: "approver" } }, at, k);
    return c;
  }
  /** A claim waiting for a decision, assigned to the approver. */
  async function assigned(approver: string, o: { student?: string } = {}) {
    const c = await draftClaim(db, { amountRupees: 500, student: o.student });
    await submitClaim(db, { claimId: c.id, studentPersonId: c.student }, new Date(), k);
    await moveClaim(db, { claimId: c.id, to: "awaiting_approver", actor: { kind: "system" } }, new Date(), k);
    await db.query("UPDATE claims SET assigned_approver_id = $2, assigned_at = now() WHERE id = $1", [c.id, approver]);
    return c;
  }
  const assignee = async (claimId: string) => (await db.query<{ a: string | null }>("SELECT assigned_approver_id AS a FROM claims WHERE id = $1", [claimId])).rows[0]!.a;

  it("a sponsor proposes an approver with a limit and daily cap; only a second sponsor's approval creates them and issues the invite", async () => {
    const [a, b] = await sponsors();
    const email = `approver-${randomUUID().slice(0, 8)}@example.org`;
    await expect(proposeApprover(db, { proposedBy: a, name: "Asha", email, limitPaise: 0 }, new Date(), k)).rejects.toMatchObject({ code: "invalid" });
    await expect(proposeApprover(db, { proposedBy: await makeStaff(db, "approver"), name: "Asha", email, limitPaise: 1_500_000 }, new Date(), k)).rejects.toThrow();
    const id = await proposeApprover(db, { proposedBy: a, name: "Asha", email, limitPaise: 1_500_000 }, new Date(), k);
    const person = (await db.query<{ subject: string }>("SELECT subject FROM two_person_actions WHERE id = $1", [id])).rows[0]!.subject;
    expect(await getApprover(db, person)).toBeNull();
    await expect(approvePending(db, { id, approvedBy: a }, {}, new Date(), k)).rejects.toMatchObject({ code: "same_person" });
    const now = new Date();
    const r = await approvePending(db, { id, approvedBy: b }, { delivery: new Capture() }, now, k);
    expect(r).toMatchObject({ kind: "approver.create", emailed: true });
    expect(r.link).toMatch(/\/staff\/accept\?token=/);
    const made = (await getApprover(db, person))!;
    expect(made).toMatchObject({ limitPaise: 1_500_000, dailyCapPaise: (await currentRuleSet(db)).values.approver_daily_cap_paise, healthCleared: false, status: "active" });
    expect(made.termUntil.getUTCFullYear()).toBe(now.getUTCFullYear() + 1);
    const invite = await db.query<{ roles: string[] }>("SELECT roles::text[] AS roles FROM staff_invites WHERE person_id = $1", [person]);
    expect(invite.rows).toEqual([{ roles: ["approver"] }]);
  });

  it("over the limit or past the daily cap, an approval is refused by the server; so is one by a paused approver or after the term", async () => {
    const ap = await makeApprover(db, { limitRupees: 10_000, capRupees: 12_000 });
    await expect(assertMayApprove(db, ap, 1_000_001, new Date())).rejects.toMatchObject({ code: "over_limit", status: 403 });
    await expect(assertMayApprove(db, ap, 1_000_000, new Date())).resolves.toMatchObject({ personId: ap });
    const day = new Date();
    await approveAs(ap, 8000, day);
    await expect(assertMayApprove(db, ap, 500_000, day)).rejects.toMatchObject({ code: "over_daily_cap", extra: { leftPaise: 400_000 } });
    await expect(assertMayApprove(db, ap, 400_000, day)).resolves.toBeTruthy();
    await expect(assertMayApprove(db, ap, 500_000, addIstDays(day, 1))).resolves.toBeTruthy(); // a new Indian day

    const [s] = await sponsors();
    await pauseApprover(db, { sponsorPersonId: s, approverPersonId: ap, reason: "on leave" }, new Date(), k);
    await expect(assertMayApprove(db, ap, 100, new Date())).rejects.toMatchObject({ code: "not_active" });
    const old = await makeApprover(db, { termUntil: new Date(Date.now() - 1000) });
    await expect(assertMayApprove(db, old, 100, new Date())).rejects.toMatchObject({ code: "term_ended" });
    await expect(assertMayApprove(db, s, 100, new Date())).rejects.toMatchObject({ code: "not_approver" });
  });

  it("raising a limit or cap, health clearance and a new term need two sponsors; narrowing is done by one, at once", async () => {
    await freeHealthSlots();
    const [a, b] = await sponsors();
    const ap = await makeApprover(db, { limitRupees: 10_000 });
    const raise = await changeApprover(db, { sponsorPersonId: a, approverPersonId: ap, changes: { limitPaise: 2_000_000 }, reason: "experienced" }, new Date(), k);
    expect(raise.done).toBe(false);
    expect((await getApprover(db, ap))!.limitPaise).toBe(1_000_000);
    if (raise.done) throw new Error("unreachable");
    await approvePending(db, { id: raise.pendingId, approvedBy: b }, {}, new Date(), k);
    expect((await getApprover(db, ap))!.limitPaise).toBe(2_000_000);

    const lower = await changeApprover(db, { sponsorPersonId: a, approverPersonId: ap, changes: { limitPaise: 500_000, dailyCapPaise: 1_000_000 }, reason: "new volunteer" }, new Date(), k);
    expect(lower).toMatchObject({ done: true, approver: { limitPaise: 500_000, dailyCapPaise: 1_000_000 } });
    await expect(changeApprover(db, { sponsorPersonId: a, approverPersonId: ap, changes: { limitPaise: 500_000 }, reason: "same" }, new Date(), k)).rejects.toMatchObject({ code: "no_change" });

    // Health clearance: two sponsors, and two people at most.
    const term = (await getApprover(db, ap))!.termUntil;
    const h = await changeApprover(db, { sponsorPersonId: a, approverPersonId: ap, changes: { healthCleared: true, renewTerm: true }, reason: "a doctor" }, new Date(), k);
    if (h.done) throw new Error("expected a second sponsor");
    await approvePending(db, { id: h.pendingId, approvedBy: b }, {}, new Date(), k);
    expect(await getApprover(db, ap)).toMatchObject({ healthCleared: true });
    expect((await getApprover(db, ap))!.termUntil.getUTCFullYear()).toBe(term.getUTCFullYear() + 1);
    await makeApprover(db, { healthCleared: true });
    const third = await makeApprover(db);
    await expect(changeApprover(db, { sponsorPersonId: a, approverPersonId: third, changes: { healthCleared: true }, reason: "a nurse" }, new Date(), k)).rejects.toMatchObject({ code: "health_full" });
    expect(await changeApprover(db, { sponsorPersonId: a, approverPersonId: ap, changes: { healthCleared: false }, reason: "stepped back" }, new Date(), k)).toMatchObject({ done: true });
  });

  it("deactivating (two sponsors) or pausing sends the approver's open claims back to round-robin", async () => {
    const [a, b] = await sponsors();
    const ap = await makeApprover(db);
    const [c1, c2] = [await assigned(ap), await assigned(ap)];
    const id = await proposeApproverDeactivation(db, { sponsorPersonId: a, approverPersonId: ap, reason: "term over, not renewing" }, new Date(), k);
    expect(await assignee(c1.id)).toBe(ap);
    await approvePending(db, { id, approvedBy: b }, {}, new Date(), k);
    expect(await getApprover(db, ap)).toMatchObject({ status: "deactivated" });
    expect([await assignee(c1.id), await assignee(c2.id)]).toEqual([null, null]);
    const events = await db.query("SELECT reason FROM claim_events WHERE claim_id = $1 AND kind = 'assignment'", [c1.id]);
    expect(events.rows).toEqual([{ reason: "returned to round-robin: the approver is no longer available" }]);
    expect((await db.query("SELECT status FROM users WHERE person_id = $1 AND role = 'approver'", [ap])).rows[0]).toEqual({ status: "deactivated" });
    await expect(db.query("UPDATE approvers SET status = 'active' WHERE person_id = $1", [ap])).rejects.toThrow(/stays so/);

    const other = await makeApprover(db);
    const c3 = await assigned(other);
    expect(await pauseApprover(db, { sponsorPersonId: a, approverPersonId: other, reason: "exams" }, new Date(), k)).toEqual({ returned: [c3.ref] });
    expect(await assignee(c3.id)).toBeNull();
    await resumeApprover(db, { sponsorPersonId: a, approverPersonId: other }, new Date(), k);
    expect(await getApprover(db, other)).toMatchObject({ status: "active", pauseReason: null });
  });

  it("who may be given a claim: limit, cap, no conflict, health-cleared for health claims", async () => {
    await freeHealthSlots();
    const [s] = await sponsors();
    const plain = await makeApprover(db, { limitRupees: 5000 });
    const health = await makeApprover(db, { limitRupees: 5000, healthCleared: true });
    const c = await assigned(plain);
    const who = (amount: number, healthClaim = false) => eligibleApprovers(db, { amountPaise: amount, studentPersonId: c.student, health: healthClaim }, new Date());
    expect(await who(400_000)).toEqual(expect.arrayContaining([plain, health]));
    expect(await who(600_000)).not.toEqual(expect.arrayContaining([plain]));
    expect(await who(400_000, true)).toContain(health);
    expect(await who(400_000, true)).not.toContain(plain);

    await addConflict(db, { sponsorPersonId: s, approverPersonId: plain, studentPersonId: c.student, reason: "cousin" }, new Date(), k);
    expect(await assignee(c.id)).toBeNull(); // the conflicted claim goes back to round-robin
    expect(await who(400_000)).not.toContain(plain);
    await expect(addConflict(db, { sponsorPersonId: s, approverPersonId: plain, studentPersonId: c.student, reason: "cousin" }, new Date(), k)).rejects.toMatchObject({ code: "conflict_exists" });
    await removeConflict(db, { sponsorPersonId: s, approverPersonId: plain, studentPersonId: c.student }, new Date(), k);
    expect(await who(400_000)).toContain(plain);
  });

  it("no activity for 14 days with an empty queue pauses an approver and tells the sponsors", async () => {
    const [s] = await sponsors();
    const quiet = await makeApprover(db, { lastActive: new Date(Date.now() - 15 * DAY_MS) });
    const busy = await makeApprover(db, { lastActive: new Date(Date.now() - 15 * DAY_MS) });
    await assigned(busy);
    const recent = await makeApprover(db, { lastActive: new Date(Date.now() - 13 * DAY_MS) });
    const r = await pauseInactiveApprovers(db, new Date(), k);
    expect(r.paused).toContain(quiet);
    expect(r.paused).not.toContain(busy);
    expect(r.paused).not.toContain(recent);
    expect(await getApprover(db, quiet)).toMatchObject({ status: "paused", pauseReason: "no activity for 14 days" });
    expect((await db.query("SELECT 1 FROM notifications WHERE person_id = $1 AND template = 'approver.paused_inactive'", [s])).rows.length).toBeGreaterThan(0);
  });
});
