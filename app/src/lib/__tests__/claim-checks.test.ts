import { describe, expect, it } from "vitest";
import { blocksFor } from "../claim-checks";
import type { BlockFacts } from "../claim-checks";

const clear: BlockFacts = { eligible: { ok: true }, overdueBill: null, overdueProof: null, unbilledAdvances: [], unfinishedCourses: [], maxUnbilledAdvances: 1, maxUnfinishedCourses: 1 };
const facts = (over: Partial<BlockFacts>): BlockFacts => ({ ...clear, ...over });
const codes = (f: BlockFacts, o: Parameters<typeof blocksFor>[1] = {}) => blocksFor(f, o).map((b) => b.code);
const ref = (n: number) => ({ id: `id-${n}`, ref: `SSDF-2026-00000${n}` });

describe("what blocks a new claim (pure rules)", () => {
  it("nothing blocks a student with nothing outstanding, for any kind of claim", () => {
    for (const claimType of [undefined, "reimbursement", "advance", "staged"] as const) expect(blocksFor(clear, { claimType })).toEqual([]);
  });
  it("a student who may not claim is blocked for everything, an emergency included, with the reason", () => {
    const f = facts({ eligible: { ok: false, reason: "Your account is suspended." } });
    for (const emergency of [false, true]) expect(blocksFor(f, { emergency })).toEqual([{ code: "not_eligible", message: "Your account is suspended." }]);
  });
  it("an overdue bill blocks every new request, naming the claim and offering the way to fix it", () => {
    const f = facts({ overdueBill: ref(1) });
    for (const claimType of ["reimbursement", "advance", "staged"] as const) expect(codes(f, { claimType })).toEqual(["bill_overdue"]);
    expect(blocksFor(f)[0]).toMatchObject({ message: "Upload the bill for SSDF-2026-000001 to make new requests.", action: { label: "Upload the bill", href: "/student/claims/id-1" } });
  });
  it("an emergency is never blocked by bills, whatever is outstanding", () => {
    const f = facts({ overdueBill: ref(1), unbilledAdvances: [ref(2)], unfinishedCourses: [ref(3)] });
    for (const claimType of ["reimbursement", "advance", "staged"] as const) expect(blocksFor(f, { claimType, emergency: true })).toEqual([]);
  });
  it("an unbilled advance blocks a NEW ADVANCE only, up to the limit", () => {
    const f = facts({ unbilledAdvances: [ref(1)] });
    expect(codes(f, { claimType: "advance" })).toEqual(["unbilled_advance"]);
    expect(codes(f, { claimType: "reimbursement" })).toEqual([]);
    expect(codes(f, { claimType: "staged" })).toEqual([]);
    expect(blocksFor(f, { claimType: "advance" })[0]!.message).toContain("SSDF-2026-000001");
  });
  it("the number of open advances allowed comes from the rules: with a limit of 2, one open advance is fine and two are not", () => {
    expect(codes(facts({ unbilledAdvances: [ref(1)], maxUnbilledAdvances: 2 }), { claimType: "advance" })).toEqual([]);
    expect(codes(facts({ unbilledAdvances: [ref(1), ref(2)], maxUnbilledAdvances: 2 }), { claimType: "advance" })).toEqual(["unbilled_advance"]);
  });
  it("an unfinished course blocks a NEW COURSE only", () => {
    const f = facts({ unfinishedCourses: [ref(1)] });
    expect(codes(f, { claimType: "staged" })).toEqual(["unfinished_course"]);
    expect(codes(f, { claimType: "reimbursement" })).toEqual([]);
    expect(codes(f, { claimType: "advance" })).toEqual([]);
  });
  it("the number of unfinished courses allowed comes from the rules: with 2 allowed, one is fine and two are not", () => {
    expect(codes(facts({ unfinishedCourses: [ref(1)], maxUnfinishedCourses: 2 }), { claimType: "staged" })).toEqual([]);
    expect(codes(facts({ unfinishedCourses: [ref(1), ref(2)], maxUnfinishedCourses: 2 }), { claimType: "staged" })).toEqual(["unfinished_course"]);
    expect(blocksFor(facts({ unfinishedCourses: [ref(1), ref(2)], maxUnfinishedCourses: 2 }), { claimType: "staged" })[0]!.message).toContain("SSDF-2026-000001");
  });
  it("a rule that allows no unfinished course at all blocks a new course without a crash, even when there is none to name", () => {
    const blocks = blocksFor(facts({ unfinishedCourses: [], maxUnfinishedCourses: 0 }), { claimType: "staged" });
    expect(blocks).toEqual([{ code: "unfinished_course", message: "A new course cannot be started now." }]);
  });
  it("every block that applies is reported together, so the student sees everything in one go", () => {
    const f = facts({ overdueBill: ref(1), unbilledAdvances: [ref(2)] });
    expect(codes(f, { claimType: "advance" })).toEqual(["bill_overdue", "unbilled_advance"]);
  });
  it("asking without a kind of claim (the home page banner) shows only what blocks every claim", () => {
    expect(codes(facts({ overdueBill: ref(1), unbilledAdvances: [ref(2)], unfinishedCourses: [ref(3)] }))).toEqual(["bill_overdue"]);
  });
});
