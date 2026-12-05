import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { verifyChain } from "../audit";
import { approveCategoryChange, proposeCategoryChange } from "../categories";
import { CLAIM_STATUSES, TRANSITIONS } from "../claim-status";
import type { ClaimStatus } from "../claim-status";
import { cancelClaim, claimTimeline, createDraft, getClaim, moveClaim, runClaimTimers, submitClaim } from "../claims";
import type { Actor } from "../claims";
import { rupees } from "../money";
import { currentRuleSet } from "../settings";
import { DAY_MS, deadlineAfterDays } from "../time";
import { hasDb, k, testPool } from "./helpers";
import { makeStaff, makeStudent } from "./students-helper";

const at = (d: Date, days: number) => new Date(d.getTime() + days * DAY_MS);

describe.skipIf(!hasDb)("claim status machine, timeline and timers (#40)", () => {
  const db = testPool();
  afterAll(() => db.end());
  let categoryId: string | undefined;
  async function category() {
    if (categoryId) return categoryId;
    const [a, b] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")];
    const id = await proposeCategoryChange(db, { proposedBy: a, op: "create", reason: "test", data: {
      name: `Exam fees ${randomUUID().slice(0, 8)}`, group: "Education", description: "", supportPeriod: "per_semester",
      minPaise: rupees(500), typicalPaise: rupees(2000), maxPaise: rupees(5000), claimTypes: ["reimbursement", "advance"], health: false, emergency: false,
    } }, new Date(), k);
    categoryId = (await approveCategoryChange(db, { id, approvedBy: b }, new Date(), k)).categoryId;
    return categoryId;
  }
  async function setup(now = new Date()) {
    const s = await makeStudent(db);
    const approver: Actor = { kind: "staff", personId: await makeStaff(db, "approver"), role: "approver" };
    const draft = await createDraft(db, { studentPersonId: s.personId, categoryId: await category(), claimType: "reimbursement", amountRequestedPaise: rupees(1500) }, now, k);
    return { s, me: { kind: "student", personId: s.personId } as Actor, approver, draft };
  }
  /** Walks a claim along the map with the right actor for each move. */
  async function walk(id: string, path: ClaimStatus[], student: Actor, staff: Actor, now = new Date()) {
    for (const to of path) {
      const c = (await getClaim(db, id))!;
      const actor = to === "submitted" || to === "awaiting_approver" && c.status === "info_requested" || to === "approved" && c.status === "partly_approved" ? student : to === "ready_to_pay" || to === "waiting_for_funds" || c.status === "submitted" ? { kind: "system" } as Actor : staff;
      await moveClaim(db, { claimId: id, to, actor }, now, k);
    }
  }

  it("the database holds exactly the map in the code", async () => {
    const { rows } = await db.query<{ from_status: string; to_status: string }>("SELECT from_status, to_status FROM claim_transitions");
    const inDb = rows.map((r) => `${r.from_status}>${r.to_status}`).sort();
    expect(inDb).toEqual(CLAIM_STATUSES.flatMap((f) => TRANSITIONS[f].map((t) => `${f}>${t}`)).sort());
    await expect(db.query("INSERT INTO claim_transitions VALUES ('draft', 'paid')")).rejects.toThrow(/write-once/);
  });

  it("a new claim is a draft with a reference, a first timeline entry and a clock of the draft days", async () => {
    const now = new Date("2026-12-05T06:00:00Z");
    const { draft } = await setup(now);
    const days = (await currentRuleSet(db)).values.draft_expiry_days; // 30 by default; other tests may change it
    expect(draft).toMatchObject({ status: "draft", timerTo: "expired", submittedAt: null });
    expect(draft.ref).toMatch(/^SSDF-2026-\d{6,}$/);
    expect(draft.timerDueAt).toEqual(deadlineAfterDays(now, days)); // end of that Indian calendar day
    if (days === 30) expect(draft.timerDueAt).toEqual(new Date("2027-01-04T18:30:00Z"));
    expect(await claimTimeline(db, draft.id, { kind: "staff" })).toHaveLength(1);
  });

  it("illegal transitions are refused, by the server and by the database", async () => {
    const { draft, me, approver } = await setup();
    await expect(moveClaim(db, { claimId: draft.id, to: "approved", actor: approver }, new Date(), k)).rejects.toMatchObject({ code: "illegal_move" });
    await expect(moveClaim(db, { claimId: draft.id, to: "submitted", actor: approver }, new Date(), k)).rejects.toMatchObject({ code: "not_your_move" });
    await submitClaim(db, { claimId: draft.id, studentPersonId: (me as { personId: string }).personId }, new Date(), k);
    await moveClaim(db, { claimId: draft.id, to: "awaiting_approver", actor: { kind: "system" } }, new Date(), k);
    await expect(moveClaim(db, { claimId: draft.id, to: "approved", actor: me }, new Date(), k)).rejects.toMatchObject({ code: "not_your_move" });
    await expect(db.query("UPDATE claims SET status = 'paid' WHERE id = $1", [draft.id])).rejects.toThrow(/cannot move from awaiting_approver to paid/);
    await expect(db.query("DELETE FROM claims WHERE id = $1", [draft.id])).rejects.toThrow(/never deleted/);
    expect((await getClaim(db, draft.id))!.status).toBe("awaiting_approver");
  });

  it("another student's claim does not exist as far as a student can tell", async () => {
    const { draft } = await setup();
    const other = await makeStudent(db);
    await expect(submitClaim(db, { claimId: draft.id, studentPersonId: other.personId }, new Date(), k)).rejects.toMatchObject({ code: "not_found" });
    await expect(cancelClaim(db, { claimId: draft.id, studentPersonId: other.personId }, new Date(), k)).rejects.toMatchObject({ code: "not_found" });
    await expect(claimTimeline(db, draft.id, { kind: "student", personId: other.personId })).rejects.toMatchObject({ code: "not_found" });
  });

  it("submitting stamps the rule version and academic year; a draft with no amount cannot be submitted", async () => {
    const now = new Date("2026-12-05T06:00:00Z");
    const s = await makeStudent(db);
    const c = await createDraft(db, { studentPersonId: s.personId, categoryId: await category(), claimType: "reimbursement" }, now, k);
    await expect(submitClaim(db, { claimId: c.id, studentPersonId: s.personId }, now, k)).rejects.toMatchObject({ code: "incomplete" });
    const { draft, me } = await setup(now);
    const { claim } = await submitClaim(db, { claimId: draft.id, studentPersonId: (me as { personId: string }).personId }, now, k);
    expect(claim).toMatchObject({ status: "submitted", academicYearEnd: 2027, submittedAt: now, timerDueAt: null, timerTo: null });
  });

  it("the student can cancel any time before a payment is recorded, and not after", async () => {
    const { draft, me, approver } = await setup();
    const sid = (me as { personId: string }).personId;
    await walk(draft.id, ["submitted", "awaiting_approver", "approved", "ready_to_pay"], me, approver);
    const two = await setup();
    await walk(two.draft.id, ["submitted", "awaiting_approver", "approved", "ready_to_pay"], two.me, two.approver);
    expect((await cancelClaim(db, { claimId: draft.id, studentPersonId: sid, reason: "Got a scholarship" }, new Date(), k)).status).toBe("cancelled");
    await moveClaim(db, { claimId: two.draft.id, to: "paid_unconfirmed", actor: { kind: "staff", personId: await makeStaff(db, "sponsor"), role: "sponsor" } }, new Date(), k);
    await expect(cancelClaim(db, { claimId: two.draft.id, studentPersonId: (two.me as { personId: string }).personId }, new Date(), k)).rejects.toMatchObject({ code: "illegal_move" });
  });

  it("each clock expires the claim once its time has passed, and not before", async () => {
    const t0 = new Date("2026-12-05T06:00:00Z");
    const draft = (await setup(t0)).draft;
    const info = await setup(t0);
    await walk(info.draft.id, ["submitted", "awaiting_approver", "info_requested"], info.me, info.approver, t0);
    const part = await setup(t0);
    await walk(part.draft.id, ["submitted", "awaiting_approver", "partly_approved"], part.me, part.approver, t0);
    const wait = await setup(t0);
    await walk(wait.draft.id, ["submitted", "awaiting_approver", "approved", "waiting_for_funds"], wait.me, wait.approver, t0);
    const status = async (id: string) => (await getClaim(db, id))!.status;
    const ids = { draft: draft.id, info: info.draft.id, part: part.draft.id, wait: wait.draft.id };
    // The clocks come from the rule set (defaults 30, 14, 7 and 60 days; other tests may have changed them).
    const r = (await currentRuleSet(db)).values;
    const clocks = [
      { id: ids.part, days: r.partly_approved_reply_days, from: "partly_approved", to: "cancelled" },
      { id: ids.info, days: r.info_requested_expiry_days, from: "info_requested", to: "expired" },
      { id: ids.draft, days: r.draft_expiry_days, from: "draft", to: "expired" },
      { id: ids.wait, days: r.waiting_for_funds_expiry_days, from: "waiting_for_funds", to: "expired" },
    ] as const;
    for (const c of clocks) {
      await runClaimTimers(db, at(t0, c.days), k); // still inside the last day
      expect(await status(c.id), `${c.from} after ${c.days} days`).toBe(c.from);
      await runClaimTimers(db, at(t0, c.days + 1), k); // the day has ended (India time)
      expect(await status(c.id), `${c.from} after ${c.days + 1} days`).toBe(c.to);
    }
    const tl = await claimTimeline(db, ids.wait, { kind: "staff" });
    expect(tl.at(-1)).toMatchObject({ from: "waiting_for_funds", to: "expired", by: "system" });
  });

  it("after downtime one run catches up on every clock, and a second run changes nothing", async () => {
    const t0 = new Date("2026-12-05T06:00:00Z");
    const a = await setup(t0);
    const b = await setup(t0);
    const empty = await createDraft(db, { studentPersonId: (a.me as { personId: string }).personId, categoryId: await category(), claimType: "reimbursement" }, t0, k); // saved without an amount
    await walk(b.draft.id, ["submitted", "awaiting_approver", "info_requested"], b.me, b.approver, t0);
    const later = at(t0, 120);
    await runClaimTimers(db, later, k);
    expect((await getClaim(db, a.draft.id))!.status).toBe("expired");
    expect((await getClaim(db, b.draft.id))!.status).toBe("expired");
    expect((await getClaim(db, empty.id))!.status).toBe("expired");
    const events = async () => (await db.query("SELECT 1 FROM claim_events WHERE claim_id = ANY($1)", [[a.draft.id, b.draft.id]])).rowCount;
    const n = await events();
    await runClaimTimers(db, later, k);
    expect(await events()).toBe(n);
  });

  it("a status without a clock clears the old one", async () => {
    const { draft, me, approver } = await setup();
    await walk(draft.id, ["submitted", "awaiting_approver", "info_requested", "awaiting_approver"], me, approver);
    expect(await getClaim(db, draft.id)).toMatchObject({ status: "awaiting_approver", timerDueAt: null, timerTo: null });
  });

  it("the student's timeline shows each step, with staff shown only as 'Approver'", async () => {
    const { draft, me, approver } = await setup();
    await walk(draft.id, ["submitted", "awaiting_approver", "info_requested", "awaiting_approver", "rejected"], me, approver);
    await moveClaim(db, { claimId: draft.id, to: "appealed", actor: me, reason: "I attached the receipt" }, new Date(), k);
    const tl = await claimTimeline(db, draft.id, { kind: "student", personId: (me as { personId: string }).personId });
    expect(tl.map((e) => [e.to, e.by])).toEqual([
      ["draft", "You"], ["submitted", "You"], ["awaiting_approver", "System"], ["info_requested", "Approver"],
      ["awaiting_approver", "You"], ["rejected", "Approver"], ["appealed", "You"],
    ]);
    expect(tl.at(-1)).toMatchObject({ label: "Appeal under review", reason: "I attached the receipt" });
    expect(JSON.stringify(tl)).not.toContain((approver as { personId: string }).personId);
    expect((await claimTimeline(db, draft.id, { kind: "staff" }))[3]!.by).toBe(`approver ${(approver as { personId: string }).personId}`);
    await expect(db.query("UPDATE claim_events SET reason = 'x' WHERE claim_id = $1", [draft.id])).rejects.toThrow(/write-once/);
    expect(await verifyChain(db)).toMatchObject({ ok: true });
  });
});
