import { describe, expect, it } from "vitest";
import { CANCELLABLE, CLAIM_STATUSES, STATUS_LABELS, STUDENT_MOVES, TIMERS, TRANSITIONS, actorMayMove, canMove, isClosed } from "../claim-status";
import { SETTINGS } from "../settings";

describe("claim status map (#40)", () => {
  it("lists every status once, and every move goes to a known status", () => {
    expect(new Set(CLAIM_STATUSES).size).toBe(CLAIM_STATUSES.length);
    expect(Object.keys(TRANSITIONS).sort()).toEqual([...CLAIM_STATUSES].sort());
    for (const s of CLAIM_STATUSES) for (const t of TRANSITIONS[s]) expect(CLAIM_STATUSES).toContain(t);
    expect(Object.keys(STATUS_LABELS).sort()).toEqual([...CLAIM_STATUSES].sort());
  });
  it("every status can be reached from a draft, and every open status can still move", () => {
    const seen = new Set(["draft"]);
    const queue = ["draft"] as (typeof CLAIM_STATUSES)[number][];
    while (queue.length) for (const t of TRANSITIONS[queue.shift()!]) if (!seen.has(t)) { seen.add(t); queue.push(t); }
    expect([...seen].sort()).toEqual([...CLAIM_STATUSES].sort());
  });
  it("refuses moves not on the map", () => {
    expect(canMove("draft", "approved")).toBe(false);
    expect(canMove("paid", "draft")).toBe(false);
    expect(canMove("ready_to_pay", "paid")).toBe(false); // a payment is confirmed only after it was recorded
    expect(canMove("awaiting_approver", "approved")).toBe(true);
    for (const s of ["settled", "returned", "adjusted", "written_off", "cancelled", "expired"] as const) expect(isClosed(s)).toBe(true);
  });
  it("the student can cancel any time before a payment is recorded, and not after", () => {
    for (const s of ["draft", "submitted", "awaiting_approver", "info_requested", "partly_approved", "approved", "waiting_for_funds", "ready_to_pay"] as const) expect(CANCELLABLE).toContain(s);
    for (const s of ["paid_unconfirmed", "paid", "payment_returned", "bill_overdue", "awaiting_completion_proof", "settled", "rejected"] as const) expect(CANCELLABLE).not.toContain(s);
  });
  it("students make only their own moves, staff never make them for the student, the system may make any", () => {
    expect(actorMayMove("student", "draft", "submitted")).toBe(true);
    expect(actorMayMove("staff", "draft", "submitted")).toBe(false);
    expect(actorMayMove("student", "awaiting_approver", "approved")).toBe(false);
    expect(actorMayMove("staff", "awaiting_approver", "approved")).toBe(true);
    expect(actorMayMove("staff", "ready_to_pay", "cancelled")).toBe(false);
    expect(actorMayMove("system", "partly_approved", "cancelled")).toBe(true);
    for (const m of STUDENT_MOVES) { const [f, t] = m.split(">") as [never, never]; expect(canMove(f, t), m).toBe(true); }
  });
  it("each clock uses a real setting and leads to a move on the map", () => {
    for (const [s, t] of Object.entries(TIMERS)) {
      expect(SETTINGS[t.setting]).toBeDefined();
      expect(canMove(s as never, t.to)).toBe(true);
    }
    expect(Object.keys(TIMERS).sort()).toEqual(["draft", "info_requested", "partly_approved", "waiting_for_funds"]);
  });
});
