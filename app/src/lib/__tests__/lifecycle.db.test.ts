import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { verifyChain } from "../audit";
import { LifecycleError, academicYearEnd, academicYearStart, decideGraduation, graduationReviewList, reconcileStudent, sendLifecycleNotices, studentClaimState, sweepLifecycle } from "../lifecycle";
import { buildJobs } from "../job-registry";
import { listInbox } from "../notifications";
import { destroyPersonData, findPersonByLookup, getField } from "../personal-data";
import { confirmImport, previewImport } from "../roll-list";
import { studentLogin } from "../student-auth";
import { hasDb, testKeys, testPool } from "./helpers";
import { Capture, ip, makeAdmin, makeStudent, PASSWORD } from "./students-helper";

const k = testKeys;
const DAY = 86_400_000;
// Passing years far in the future (the import accepts up to 2200), a different set on each run, so the lists
// and notices of earlier runs on the same database do not interfere. Yearly markers are cleared first.
const Y = 2101 + Math.floor(Math.random() * 10);
let offset = 0;
const nextYear = () => Y + (offset += 8); // each test gets its own years (it uses y .. y+5)
const at = (end: number) => academicYearStart(end); // the moment the academic year ending `end` begins
const ms = (d: Date, n: number) => new Date(d.getTime() + n);

describe.skipIf(!hasDb)("student lifecycle (#31)", () => {
  const db = testPool();
  afterAll(() => db.end());
  beforeAll(async () => { await db.query("DELETE FROM lifecycle_markers WHERE key ~ '^(grad-warning|allowance-reset)-2[12][0-9][0-9]$'"); });
  const sweep = (now: Date, ids: string[]) => sweepLifecycle(db, now, { only: ids, keys: k });
  const status = async (id: string) => (await db.query("SELECT status FROM students WHERE person_id = $1", [id])).rows[0].status as string;

  it("graduates at the June rollover, not a minute before, and a second run changes nothing", async () => {
    const y = nextYear();
    const s = await makeStudent(db, { year: y });
    expect(await status(s.personId)).toBe("active");
    expect(await sweep(ms(at(y + 1), -60_000), [s.personId])).toMatchObject({ graduated: 0, unchanged: 1 }); // 31 May 23:59 India
    expect(await status(s.personId)).toBe("active");
    expect(await sweep(at(y + 1), [s.personId])).toMatchObject({ graduated: 1 });
    expect(await status(s.personId)).toBe("graduated");
    expect(await sweep(at(y + 1), [s.personId])).toMatchObject({ graduated: 0, expired: 0, reactivated: 0, unchanged: 1 });
    const ev = await db.query("SELECT reason FROM audit_events WHERE action = 'student.status_changed' AND entity_id = $1", [s.personId]);
    expect(ev.rows).toEqual([{ reason: `active -> graduated (academic year ${y}-${String(y + 1).slice(2)})` }]);
    const note = (await listInbox(db, s.personId)).find((i) => i.template === "student.graduated");
    expect(note?.body).toContain(`academic year ending ${y + 3}`);
    expect(await verifyChain(db)).toMatchObject({ ok: true });
  });

  it("a graduate can claim inside the 3-year window and not after; the window closes on time even before the daily job runs", async () => {
    const y = nextYear();
    const s = await makeStudent(db, { year: y });
    const state = (now: Date) => studentClaimState(db, s.personId, now);
    expect(await state(ms(at(y + 1), -1))).toMatchObject({ eligible: true, status: "active" });
    expect(await state(at(y + 1))).toMatchObject({ eligible: true, status: "graduated", claimsUntilAcademicYearEnd: y + 3 });
    expect(await state(ms(at(y + 4), -1))).toMatchObject({ eligible: true, status: "graduated" }); // 31 May of year y+3
    expect(await state(at(y + 4))).toMatchObject({ eligible: false, status: "expired" }); // 1 June of year y+3
    expect((await state(at(y + 4))).reason).toContain("window");
  });

  it("an expired student's record and ID are kept, and they can still sign in to close bills", async () => {
    const y = nextYear();
    const s = await makeStudent(db, { year: y });
    await sweep(at(y + 1), [s.personId]);
    expect(await sweep(at(y + 4), [s.personId])).toMatchObject({ expired: 1 });
    expect(await status(s.personId)).toBe("expired");
    expect(await findPersonByLookup(db, "student_id", s.id, k)).toBe(s.personId); // the ID is still there
    expect(await getField(db, s.personId, "name", k)).toBe("Priya Sharma");
    expect(await getField(db, s.personId, "mobile", k)).toBe(s.mobile);
    expect((await db.query("SELECT 1 FROM students WHERE person_id = $1", [s.personId])).rows).toHaveLength(1);
    expect((await studentLogin(db, { studentId: s.id, password: PASSWORD }, { ip: ip() }, new Date(), k)).ok).toBe(true);
    expect(await studentClaimState(db, s.personId, at(y + 4))).toMatchObject({ eligible: false });
    expect((await listInbox(db, s.personId)).some((i) => i.template === "student.expired")).toBe(true);
  });

  it("suspended and dropped-out students are never changed by the lifecycle", async () => {
    const y = nextYear();
    const a = await makeStudent(db, { year: y }), b = await makeStudent(db, { year: y });
    await db.query("UPDATE students SET status = 'suspended' WHERE person_id = $1", [a.personId]);
    await db.query("UPDATE students SET status = 'dropped_out' WHERE person_id = $1", [b.personId]);
    expect(await sweep(at(y + 10), [a.personId, b.personId])).toMatchObject({ graduated: 0, expired: 0, reactivated: 0, unchanged: 0 });
    expect(await status(a.personId)).toBe("suspended");
    expect(await status(b.personId)).toBe("dropped_out");
    expect(await studentClaimState(db, a.personId, at(y))).toMatchObject({ eligible: false, status: "suspended" });
    expect(await studentClaimState(db, b.personId, at(y))).toMatchObject({ eligible: false, status: "dropped_out" });
  });

  it("the review list shows final-year students, and keep-active (with a reason) holds one back for another year", async () => {
    const y = nextYear();
    const admin = await makeAdmin(db);
    const [a, b, other] = [await makeStudent(db, { year: y }), await makeStudent(db, { year: y }), await makeStudent(db, { year: y + 2 })];
    const now = ms(at(y), 5 * DAY); // inside the final academic year (ending y)
    const ours = <T extends { personId: string }>(items: T[]) => items.filter((i) => [a.personId, b.personId, other.personId].includes(i.personId));
    const list = await graduationReviewList(db, now, k);
    expect(ours(list.items).map((i) => i.personId).sort()).toEqual([a.personId, b.personId].sort()); // not the student with two years to go
    expect(ours(list.items)[0]).toMatchObject({ studentId: expect.any(String), name: "Priya Sharma", decision: null });
    expect(list.rolloverAt.toISOString()).toBe(at(y + 1).toISOString());

    await expect(decideGraduation(db, { adminId: admin, decisions: [{ personId: a.personId, decision: "keep_active" }] }, {}, now, k)).rejects.toMatchObject({ code: "reason_required" });
    await expect(decideGraduation(db, { adminId: admin, decisions: [{ personId: other.personId, decision: "graduate" }] }, {}, now, k)).rejects.toMatchObject({ code: "not_in_list" });
    // all or nothing: one bad item stops the whole request
    await expect(decideGraduation(db, { adminId: admin, decisions: [{ personId: a.personId, decision: "graduate" }, { personId: other.personId, decision: "graduate" }] }, {}, now, k)).rejects.toBeInstanceOf(LifecycleError);
    expect(ours((await graduationReviewList(db, now, k)).items).every((i) => i.decision === null)).toBe(true);

    expect(await decideGraduation(db, { adminId: admin, decisions: [{ personId: a.personId, decision: "keep_active", reason: "two backlogs" }, { personId: b.personId, decision: "graduate" }] }, {}, now, k)).toEqual({ graduate: 1, keepActive: 1 });
    expect((await graduationReviewList(db, now, k)).items.find((i) => i.personId === a.personId)).toMatchObject({ decision: "keep_active", reason: "two backlogs" });

    // at the rollover b graduates and a stays active
    await sweep(at(y + 1), [a.personId, b.personId]);
    expect(await status(b.personId)).toBe("graduated");
    expect(await status(a.personId)).toBe("active");
    expect(await studentClaimState(db, a.personId, at(y + 1))).toMatchObject({ eligible: true, status: "active" });
    // a is on next year's list, and graduates the year after unless kept again
    expect((await graduationReviewList(db, ms(at(y + 1), 5 * DAY), k)).items.map((i) => i.personId)).toContain(a.personId);
    await sweep(at(y + 2), [a.personId]);
    expect(await status(a.personId)).toBe("graduated");
    // the decisions are audited
    const ev = await db.query("SELECT reason FROM audit_events WHERE action = 'graduation.decision' AND entity_id = $1", [a.personId]);
    expect(ev.rows[0].reason).toBe("keep active: two backlogs");
  });

  it("a student whose data was erased does not break the review list and is not on it", async () => {
    const y = nextYear();
    const [keep, erased] = [await makeStudent(db, { year: y }), await makeStudent(db, { year: y })];
    await destroyPersonData(db, erased.personId);
    const list = await graduationReviewList(db, ms(at(y), 5 * DAY), k);
    const ids = list.items.map((i) => i.personId);
    expect(ids).toContain(keep.personId);
    expect(ids).not.toContain(erased.personId);
    // the lifecycle itself still applies to the erased student's record (the row is kept for the accounts)
    expect(await sweep(at(y + 1), [erased.personId])).toMatchObject({ graduated: 1 });
  });

  it("a year-back from the roll list brings a graduate back to ACTIVE, and the change is audited", async () => {
    const y = nextYear();
    const s = await makeStudent(db, { year: y });
    await sweep(at(y + 1), [s.personId]);
    expect(await status(s.personId)).toBe("graduated");
    const admin = await makeAdmin(db);
    const csv = `student_id,name,passing_year,dob\n${s.id},Priya Sharma,${y + 1},2003-05-04\n`;
    const { batchId, report } = await previewImport(db, { csv, uploadedBy: admin }, {}, k);
    expect(report.needsReason).toBe(true);
    await confirmImport(db, { batchId, confirmedBy: admin, reason: "year back: backlog" }, {}, k);
    expect(await status(s.personId)).toBe("active");
    const ev = await db.query("SELECT reason FROM audit_events WHERE action = 'student.status_changed' AND entity_id = $1 ORDER BY seq", [s.personId]);
    expect(ev.rows.map((r) => r.reason.split(" (")[0])).toEqual(["active -> graduated", "graduated -> active"]);
  });

  it("reconciling one student right after a change works inside the caller's transaction", async () => {
    const y = nextYear();
    const s = await makeStudent(db, { year: y });
    expect(await reconcileStudent(db, s.personId, at(y + 1), k)).toEqual({ from: "active", to: "graduated" });
    expect(await reconcileStudent(db, s.personId, at(y + 1), k)).toBeNull();
    expect(await reconcileStudent(db, "00000000-0000-0000-0000-000000000000", at(y + 1), k)).toBeNull();
  });

  it("a student whose passing year is already past starts as graduated or expired, so the window is right from day one", async () => {
    const thisEnd = academicYearEnd(new Date());
    const grad = await makeStudent(db, { year: thisEnd - 2 });
    const old = await makeStudent(db, { year: thisEnd - 6 });
    expect(await status(grad.personId)).toBe("graduated");
    expect(await status(old.personId)).toBe("expired");
  });

  it("the graduation warning goes once, in the 30 days before the rollover, to final-year students and admins", async () => {
    const y = nextYear();
    const admin = await makeAdmin(db);
    const s = await makeStudent(db, { year: y });
    const early = ms(at(y + 1), -31 * DAY), inWindow = ms(at(y + 1), -29 * DAY);
    expect(await sendLifecycleNotices(db, early)).toMatchObject({ graduationWarnings: 0, adminNotified: 0 });
    expect((await listInbox(db, s.personId)).some((i) => i.template === "student.graduation_warning")).toBe(false);

    const first = await sendLifecycleNotices(db, inWindow);
    expect(first.graduationWarnings).toBeGreaterThanOrEqual(1);
    expect((await listInbox(db, s.personId)).filter((i) => i.template === "student.graduation_warning")).toHaveLength(1);
    expect((await listInbox(db, admin)).filter((i) => i.template === "admin.graduation_review")).toHaveLength(1);
    expect((await listInbox(db, s.personId)).find((i) => i.template === "student.graduation_warning")!.body).toContain("Close any open bills first");
    expect(await sendLifecycleNotices(db, ms(inWindow, DAY))).toMatchObject({ graduationWarnings: 0, adminNotified: 0 }); // already sent
    expect(await sendLifecycleNotices(db, ms(at(y + 1), -1000))).toMatchObject({ graduationWarnings: 0 });
  });

  it("the allowance-reset notice goes once, just after the rollover, and not when switched on mid-year", async () => {
    const y = nextYear();
    const s = await makeStudent(db, { year: y + 5 }); // still active in the year that starts at `at(y)`
    expect(await sendLifecycleNotices(db, ms(at(y), 40 * DAY))).toMatchObject({ allowanceResets: 0 }); // mid-year: no announcement
    const r = await sendLifecycleNotices(db, ms(at(y), 2 * DAY));
    expect(r.allowanceResets).toBeGreaterThanOrEqual(1);
    expect((await listInbox(db, s.personId)).filter((i) => i.template === "allowance.reset")).toHaveLength(1);
    expect(await sendLifecycleNotices(db, ms(at(y), 3 * DAY))).toMatchObject({ allowanceResets: 0 });
  });

  it("is a built-in job and can run twice with no further effect", async () => {
    const job = buildJobs({ delivery: new Capture() }).find((j) => j.name === "student-lifecycle")!;
    expect(job.schedule).toEqual({ kind: "daily", at: "04:00" });
    const now = new Date();
    await job.run({ pool: db, now, slot: now });
    expect(await job.run({ pool: db, now, slot: now })).toMatchObject({ graduated: 0, expired: 0, reactivated: 0 });
  });
});
