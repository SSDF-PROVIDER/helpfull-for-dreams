import { afterAll, describe, expect, it } from "vitest";
import { periodWindow } from "../allowance";
import { approveCategoryChange, proposeCategoryChange } from "../categories";
import { submitDraft } from "../claim-form";
import { getClaim } from "../claims";
import { CURRENT_DECLARATION } from "../declaration";
import { recurringOf, confirmMonth, istMonth, runRecurringClaims, startRecurring, stopRecurring } from "../recurring";
import { latestRouting } from "../routing";
import { currentRuleSet } from "../settings";
import { editStudent } from "../students-admin";
import { addIstDays, istDate } from "../time";
import { FakeScanner } from "../virus-scan";
import { categoryWith, readyReimbursement, student, uniqueBill } from "./claim-flow-helper";
import { png } from "./files";
import { hasDb, k, testPool } from "./helpers";
import { makeStaff } from "./students-helper";

describe.skipIf(!hasDb)("recurring monthly claims (#75)", () => {
  const db = testPool();
  afterAll(() => db.end());
  const scanner = new FakeScanner();
  const inbox = async (person: string, template: string) => (await db.query("SELECT 1 FROM notifications WHERE person_id = $1 AND template = $2", [person, template])).rows.length;
  const claimsOf = async (person: string) => Number((await db.query<{ n: string }>("SELECT count(*) AS n FROM claims WHERE student_person_id = $1", [person])).rows[0]!.n);
  const monthly = () => categoryWith(db, { period: "monthly", minRupees: 500, typicalRupees: 1500, maxRupees: 5000 });

  /** A day well inside a semester, so the next month is still in it (another file may move the academic year's start). */
  async function firstDay(): Promise<Date> {
    const sem = periodWindow("per_semester", new Date(), (await currentRuleSet(db)).values.academic_year_start_month)!;
    const now = new Date();
    return addIstDays(now, 40) < sem.to! ? now : addIstDays(sem.to!, 1);
  }

  /** A student whose first month (Rs 1,000) in a monthly category is approved, with the repeat turned on. */
  async function repeating(o: { categoryId?: string } = {}) {
    const t0 = await firstDay();
    const s = await student(db), cat = o.categoryId ?? await monthly();
    const view = await readyReimbursement(db, s, cat, 1000, t0);
    const first = await submitDraft(db, { claimId: view.claim.id, studentPersonId: s, declarationVersion: CURRENT_DECLARATION, accepted: true }, t0, k);
    expect(first.status).not.toBe("awaiting_approver"); // approved automatically
    const r = await startRecurring(db, { studentPersonId: s, claimId: first.id }, t0, k);
    return { s, cat, first, r, t0, month2: addIstDays(t0, 32) };
  }
  const confirm = (s: string, recurringId: string, at: Date, amountRupees = 1000) =>
    confirmMonth(db, { studentPersonId: s, recurringId, file: png(), billNumber: uniqueBill(), billDate: istDate(at), amountPaise: amountRupees * 100, declarationVersion: CURRENT_DECLARATION, accepted: true }, {}, at, { scanner }, k);

  it("turned on after the first month is approved; each month needs the student's confirmation with a receipt; the same amount is approved automatically", async () => {
    const { s, first, r, t0, month2 } = await repeating();
    expect(r).toMatchObject({ status: "active", amountPaise: 100_000, lastConfirmedMonth: istMonth(t0) });
    await expect(startRecurring(db, { studentPersonId: s, claimId: first.id }, t0, k)).rejects.toMatchObject({ code: "already_on" });
    await expect(confirm(s, r.id, t0)).rejects.toMatchObject({ code: "already_confirmed" }); // the first month is the claim itself

    // Next month: the student is reminded; nothing is claimed until they confirm.
    const before = await claimsOf(s);
    await runRecurringClaims(db, month2, k, { studentPersonIds: [s] });
    await runRecurringClaims(db, month2, k, { studentPersonIds: [s] });
    expect(await inbox(s, "recurring.to_confirm")).toBe(1);
    expect(await claimsOf(s)).toBe(before);

    const second = await confirm(s, r.id, month2);
    expect(second.status).not.toBe("awaiting_approver");
    expect(await latestRouting(db, second.id)).toMatchObject({ route: "auto", reasons: ["auto_recurring"] });
    expect((await getClaim(db, second.id))!.categoryVersionId).toBe(first.categoryVersionId);
    expect((await recurringOf(db, s))[0]).toMatchObject({ lastConfirmedMonth: istMonth(month2), lastClaimId: second.id });
    await expect(confirm(s, r.id, month2)).rejects.toMatchObject({ code: "already_confirmed" });
  });

  it("a different amount goes through normal approval", async () => {
    const { s, r, month2 } = await repeating();
    // Rs 2,000 is over the category's Typical: by the normal rules it waits for an approver.
    const changed = await confirm(s, r.id, month2, 2000);
    expect(changed.status).toBe("awaiting_approver");
    expect(await latestRouting(db, changed.id)).toMatchObject({ route: "approver", reasons: ["over_typical"] });
  });

  it("only an approved reimbursement in a monthly category can repeat", async () => {
    const t0 = await firstDay();
    const s = await student(db);
    const yearly = await categoryWith(db, { period: "per_year", minRupees: 500, typicalRupees: 1500, maxRupees: 5000 });
    const v = await readyReimbursement(db, s, yearly, 1000, t0);
    const c = await submitDraft(db, { claimId: v.claim.id, studentPersonId: s, declarationVersion: CURRENT_DECLARATION, accepted: true }, t0, k);
    await expect(startRecurring(db, { studentPersonId: s, claimId: c.id }, t0, k)).rejects.toMatchObject({ code: "not_allowed" });
    const draft = await readyReimbursement(db, s, await monthly(), 1000, t0);
    await expect(startRecurring(db, { studentPersonId: s, claimId: draft.claim.id }, t0, k)).rejects.toMatchObject({ code: "not_allowed" });
    await expect(startRecurring(db, { studentPersonId: await student(db), claimId: c.id }, t0, k)).rejects.toMatchObject({ code: "not_found" });
  });

  it("stops on any change of the student's status, when the category is retired, at the end of the semester, or when the student turns it off", async () => {
    // The student's status changes.
    const a = await repeating();
    await editStudent(db, { adminId: await makeStaff(db, "admin"), personId: a.s, changes: { status: "suspended" }, reason: "under review" }, {}, a.t0, k);
    expect((await recurringOf(db, a.s))[0]).toMatchObject({ status: "stopped", stopReason: "the student's status is now suspended" });
    expect(await inbox(a.s, "recurring.stopped")).toBe(1);
    await editStudent(db, { adminId: await makeStaff(db, "admin"), personId: a.s, changes: { status: "active" }, reason: "cleared" }, {}, a.t0, k);
    await expect(confirm(a.s, a.r.id, a.month2)).rejects.toMatchObject({ code: "stopped" }); // stays stopped
    await expect(db.query("UPDATE recurring_claims SET status = 'active', stop_reason = NULL, stopped_at = NULL WHERE id = $1", [a.r.id])).rejects.toThrow(/stays stopped/);

    // The category is retired.
    const b = await repeating();
    const [x, y] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")];
    await approveCategoryChange(db, { id: await proposeCategoryChange(db, { proposedBy: x, op: "retire", categoryId: b.cat, reason: "no longer funded" }, new Date(), k), approvedBy: y }, new Date(), k);
    await expect(confirm(b.s, b.r.id, b.month2)).rejects.toMatchObject({ code: "stopped" });
    expect((await recurringOf(db, b.s))[0]).toMatchObject({ status: "stopped", stopReason: "the category was retired" });

    // The semester ends.
    const c = await repeating();
    await runRecurringClaims(db, c.r.until, k, { studentPersonIds: [c.s] });
    expect((await recurringOf(db, c.s))[0]).toMatchObject({ status: "stopped", stopReason: "the semester has ended" });

    // The student turns it off (and may turn on a new one later).
    const d = await repeating();
    await stopRecurring(db, { studentPersonId: d.s, recurringId: d.r.id }, d.t0, k);
    expect((await recurringOf(db, d.s))[0]).toMatchObject({ status: "stopped", stopReason: "turned off by the student" });
    expect(await inbox(d.s, "recurring.stopped")).toBe(0);
    await expect(stopRecurring(db, { studentPersonId: d.s, recurringId: d.r.id }, d.t0, k)).rejects.toMatchObject({ code: "stopped" });
  });
});
