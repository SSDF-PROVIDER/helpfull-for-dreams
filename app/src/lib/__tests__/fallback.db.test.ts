import { UPLOAD, detectMime } from "../file-check";
import { infectedJpeg, jpeg } from "./files";
import { FakeScanner } from "../virus-scan";
import { afterAll, describe, expect, it } from "vitest";
import { verifyChain } from "../audit";
import { FALLBACK, FallbackError, fallbackDecide, fallbackImage, fallbackQueue, fallbackResubmit, fallbackStart, fallbackStatus, fallbackVerify, purgeExpiredProofs, rescanPendingProofs } from "../fallback";
import type { FallbackInput } from "../fallback";
import { findPersonByLookup, getField } from "../personal-data";
import { resolveSession } from "../sessions";
import { studentLogin } from "../student-auth";
import { rolesOf } from "../users";
import { hasDb, k, testPool, uid } from "./helpers";
import { Capture, PASSWORD, freshMobile, hours, ip, makeAdmin, makeStudent, mins } from "./students-helper";

const JPEG = jpeg;

describe("file type detection", () => {
  it("reads the real type from the first bytes", () => {
    expect(detectMime(JPEG())).toBe("image/jpeg");
    expect(detectMime(Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("x")]))).toBe("image/png");
    expect(detectMime(Buffer.from("%PDF-1.7 ..."))).toBe("application/pdf");
    expect(detectMime(Buffer.from("MZ executable"))).toBeNull();
    expect(detectMime(Buffer.from("just text, renamed .jpg"))).toBeNull();
  });
});

describe.skipIf(!hasDb)("fallback sign-up (#93)", () => {
  const db = testPool();
  afterAll(() => db.end());

  const input = (over: Partial<FallbackInput> = {}): FallbackInput => ({
    studentId: uid(), name: "New Admission", passingYear: 2029, mobile: freshMobile(), email: undefined, password: PASSWORD, proofType: "id_card", file: JPEG(), ...over,
  });
  async function submitted(over: Partial<FallbackInput> = {}, scanner: FakeScanner = new FakeScanner()) {
    const d = new Capture();
    const i = input(over);
    const now = new Date();
    const r = await fallbackStart(db, i, { ip: ip() }, now, { delivery: d, scanner }, k);
    if (r.status !== "otp_sent") throw new Error(`start: ${r.status}`);
    const v = await fallbackVerify(db, { applicationToken: r.applicationToken, code: d.code("sms") }, {}, now, k);
    if (!v.ok) throw new Error("verify failed");
    const item = (await fallbackQueue(db, k)).find((q) => q.entered.studentId === i.studentId)!;
    return { i, d, now, token: r.applicationToken, item };
  }

  it("a student not on the list uploads a proof, confirms their mobile, and appears in the admin queue", async () => {
    const { i, item } = await submitted();
    expect(item).toMatchObject({ attemptNo: 1, proofType: "id_card", entered: { studentId: i.studentId, name: "New Admission", passingYear: 2029 }, rollList: { onList: false } });
  });

  it("nothing reaches the admin before the mobile code is confirmed", async () => {
    const d = new Capture();
    const i = input();
    const r = await fallbackStart(db, i, { ip: ip() }, new Date(), { delivery: d }, k);
    if (r.status !== "otp_sent") throw new Error("start");
    expect((await fallbackQueue(db, k)).some((q) => q.entered.studentId === i.studentId)).toBe(false);
    expect((await fallbackVerify(db, { applicationToken: r.applicationToken, code: "000000" }, {}, new Date(), k)).ok).toBe(false);
    expect((await fallbackQueue(db, k)).some((q) => q.entered.studentId === i.studentId)).toBe(false);
  });

  it("matched students never enter the queue, and an existing account cannot apply again", async () => {
    const s = await makeStudent(db);
    const queue = await fallbackQueue(db, k);
    expect(queue.some((q) => q.entered.studentId === s.id)).toBe(false);
    expect(await fallbackStart(db, input({ studentId: s.id }), { ip: ip() }, new Date(), { delivery: new Capture() }, k)).toEqual({ status: "not_available" });
  });

  it("approve makes the account ACTIVE at once; the student signs in with the password they chose", async () => {
    const { i, item, now } = await submitted();
    const admin = await makeAdmin(db);
    await fallbackDecide(db, { applicationId: item.id, adminId: admin, decision: "approve" }, {}, now, k);
    const login = await studentLogin(db, { studentId: i.studentId, password: PASSWORD }, { ip: ip() }, mins(now, 1), k);
    expect(login.ok).toBe(true);
    if (!login.ok) return;
    expect(await rolesOf(db, login.personId)).toEqual(["student"]);
    expect((await db.query("SELECT status, source, passing_year FROM students WHERE person_id = $1", [login.personId])).rows[0]).toEqual({ status: "active", source: "fallback", passing_year: 2029 });
    expect(await getField(db, login.personId, "name", k)).toBe("New Admission");
    expect(await resolveSession(db, login.token, mins(now, 1))).toMatchObject({ roles: ["student"] });
  });

  it("reject needs a reason; the student sees it, fixes the proof and resends without a new code when the mobile is unchanged", async () => {
    const { i, item, token, now } = await submitted();
    const admin = await makeAdmin(db);
    await expect(fallbackDecide(db, { applicationId: item.id, adminId: admin, decision: "reject" }, {}, now, k)).rejects.toMatchObject({ code: "reason_required" });
    await fallbackDecide(db, { applicationId: item.id, adminId: admin, decision: "reject", reason: "Photo is blurred" }, {}, now, k);
    expect(await fallbackStatus(db, { applicationToken: token })).toMatchObject({ status: "rejected", rejectReason: "Photo is blurred", canResubmit: true, resubmissionsLeft: 3 });
    expect((await studentLogin(db, { studentId: i.studentId, password: PASSWORD }, { ip: ip() }, now, k)).ok).toBe(false); // still no account
    const r = await fallbackResubmit(db, { ...i, applicationToken: token, file: JPEG("clear") }, {}, mins(now, 5), { delivery: new Capture() }, k);
    expect(r).toEqual({ status: "pending_review" });
    expect((await fallbackQueue(db, k)).find((q) => q.entered.studentId === i.studentId)).toMatchObject({ attemptNo: 2 });
  });

  it("a changed mobile number on resubmission needs a new code first", async () => {
    const { i, item, token, now } = await submitted();
    const admin = await makeAdmin(db);
    await fallbackDecide(db, { applicationId: item.id, adminId: admin, decision: "reject", reason: "Wrong number" }, {}, now, k);
    const d = new Capture();
    const r = await fallbackResubmit(db, { ...i, mobile: freshMobile(), applicationToken: token }, {}, mins(now, 5), { delivery: d }, k);
    expect(r).toEqual({ status: "otp_sent" });
    expect((await fallbackQueue(db, k)).some((q) => q.entered.studentId === i.studentId)).toBe(false);
    expect((await fallbackVerify(db, { applicationToken: token, code: d.code("sms") }, {}, mins(now, 6), k)).ok).toBe(true);
  });

  it("the fourth resubmission is refused with 'contact the fund'", async () => {
    const { i, item, token, now } = await submitted();
    const admin = await makeAdmin(db);
    let id = item.id;
    for (let n = 1; n <= FALLBACK.maxResubmissions; n++) {
      await fallbackDecide(db, { applicationId: id, adminId: admin, decision: "reject", reason: `try ${n}` }, {}, mins(now, n), k);
      const r = await fallbackResubmit(db, { ...i, applicationToken: token }, {}, mins(now, n), { delivery: new Capture() }, k);
      expect(r.status).toBe("pending_review");
      id = (await fallbackQueue(db, k)).find((q) => q.entered.studentId === i.studentId)!.id;
    }
    await fallbackDecide(db, { applicationId: id, adminId: admin, decision: "reject", reason: "still wrong" }, {}, mins(now, 10), k);
    const fourth = await fallbackResubmit(db, { ...i, applicationToken: token }, {}, mins(now, 11), { delivery: new Capture() }, k);
    expect(fourth).toMatchObject({ status: "limit_reached", message: expect.stringContaining("contact the fund") });
    expect(await fallbackStatus(db, { applicationToken: token })).toMatchObject({ canResubmit: false, resubmissionsLeft: 0, message: expect.stringContaining("contact the fund") });
  });

  it("the image is stored encrypted, opens for an admin only while pending review, and every view is audited", async () => {
    const file = JPEG("viewme");
    const { item, now } = await submitted({ file });
    const raw = await db.query<{ image_enc: Buffer }>("SELECT image_enc FROM fallback_applications WHERE id = $1", [item.id]);
    expect(raw.rows[0]!.image_enc.includes(Buffer.from("viewme"))).toBe(false);
    const admin = await makeAdmin(db);
    const shown = await fallbackImage(db, { applicationId: item.id, adminId: admin }, {}, k);
    expect(shown.mime).toBe("image/jpeg");
    expect(shown.bytes.equals(file)).toBe(true);
    const views = await db.query("SELECT count(*)::int AS n FROM audit_events WHERE action = 'view' AND actor_person_id = $1 AND entity_id = $2", [admin, item.id]);
    expect(views.rows[0].n).toBe(1);
    await fallbackDecide(db, { applicationId: item.id, adminId: admin, decision: "approve" }, {}, now, k);
    await expect(fallbackImage(db, { applicationId: item.id, adminId: admin }, {}, k)).rejects.toMatchObject({ code: "not_viewable" });
  });

  it("rejects files that are not JPEG, PNG or PDF, or are too large, and weak passwords", async () => {
    const d = new Capture();
    const start = (over: Partial<FallbackInput>) => fallbackStart(db, input(over), { ip: ip() }, new Date(), { delivery: d }, k);
    await expect(start({ file: Buffer.from("MZ not an image") })).rejects.toMatchObject({ code: "invalid_input" });
    await expect(start({ file: Buffer.alloc(0) })).rejects.toMatchObject({ code: "invalid_input" });
    await expect(start({ file: Buffer.concat([JPEG(), Buffer.alloc(UPLOAD.maxBytes)]) })).rejects.toMatchObject({ code: "invalid_input" });
    await expect(start({ proofType: "passport" })).rejects.toMatchObject({ code: "invalid_input" });
    await expect(start({ password: "short" })).rejects.toMatchObject({ code: "invalid_input" });
    expect(d.messages).toHaveLength(0);
  });

  it("the proof image is deleted 90 days after the decision, not before", async () => {
    const { item, now } = await submitted();
    const admin = await makeAdmin(db);
    await fallbackDecide(db, { applicationId: item.id, adminId: admin, decision: "reject", reason: "no" }, {}, now, k);
    const has = async () => (await db.query("SELECT image_enc IS NOT NULL AS has FROM fallback_applications WHERE id = $1", [item.id])).rows[0].has;
    expect(await purgeExpiredProofs(db, hours(now, 24 * 89), k)).toBe(0);
    expect(await has()).toBe(true);
    await purgeExpiredProofs(db, hours(now, 24 * 90 + 1), k);
    expect(await has()).toBe(false);
    await expect(fallbackImage(db, { applicationId: item.id, adminId: admin }, {}, k)).rejects.toBeInstanceOf(FallbackError);
  });

  it("an application is audited and the chain stays valid", async () => {
    const { item, now } = await submitted();
    await fallbackDecide(db, { applicationId: item.id, adminId: await makeAdmin(db), decision: "approve" }, {}, now, k);
    const a = (await db.query<{ action: string }>("SELECT action FROM audit_events WHERE entity_id = $1", [item.id])).rows.map((r) => r.action);
    expect(a).toEqual(expect.arrayContaining(["fallback.started", "fallback.submitted", "fallback.approve"]));
    expect(await verifyChain(db)).toMatchObject({ ok: true });
  });

  it("a second application for the same new student ID is refused while one exists", async () => {
    const { i } = await submitted();
    expect(await fallbackStart(db, { ...i, file: JPEG() }, { ip: ip() }, new Date(), { delivery: new Capture() }, k)).toEqual({ status: "already_submitted" });
  });

  describe("virus check on the proof picture", () => {
    const adminView = async (item: { id: string }) => fallbackImage(db, { applicationId: item.id, adminId: await makeAdmin(db) }, {}, k);

    it("an infected picture is refused, and nothing about the application is kept", async () => {
      const i = input({ file: infectedJpeg() });
      const err = await fallbackStart(db, i, { ip: ip() }, new Date(), { delivery: new Capture(), scanner: new FakeScanner() }, k).catch((e) => e);
      expect(err).toMatchObject({ code: "invalid_input" });
      expect(err.details.join(" ")).toContain("virus");
      expect(await findPersonByLookup(db, "student_id", i.studentId, k)).toBeNull();
    });
    it("a clean picture is marked clean and opens", async () => {
      const { item } = await submitted();
      expect(item.scanStatus).toBe("clean");
      expect((await adminView(item)).mime).toBe("image/jpeg");
    });
    it("scanner down: the application is accepted but the picture shows as 'checking' and cannot be opened or approved", async () => {
      const down = new FakeScanner(); down.down = true;
      const { item, now } = await submitted({}, down);
      expect(item.scanStatus).toBe("pending");
      await expect(adminView(item)).rejects.toMatchObject({ code: "not_scanned", status: 409 });
      await expect(fallbackDecide(db, { applicationId: item.id, adminId: await makeAdmin(db), decision: "approve" }, {}, now, k)).rejects.toMatchObject({ code: "not_scanned" });
      expect(await rescanPendingProofs(db, { scanner: down }, now, k)).toMatchObject({ clean: 0, infected: 0 }); // still down: nothing changes
      expect((await fallbackQueue(db, k)).find((q) => q.id === item.id)!.scanStatus).toBe("pending");
    });
    it("once the scanner is back the picture passes, opens, and the sign-up can be approved", async () => {
      const down = new FakeScanner(); down.down = true;
      const { item, now } = await submitted({}, down);
      await rescanPendingProofs(db, { scanner: new FakeScanner() }, now, k);
      expect((await fallbackQueue(db, k)).find((q) => q.id === item.id)!.scanStatus).toBe("clean");
      expect((await adminView(item)).bytes.length).toBeGreaterThan(0);
      await expect(fallbackDecide(db, { applicationId: item.id, adminId: await makeAdmin(db), decision: "approve" }, {}, now, k)).resolves.toBeUndefined();
    });
    it("a virus found later wipes the picture and rejects the application with a reason, and the student can send a clean copy", async () => {
      const down = new FakeScanner(); down.down = true;
      const { i, item, token, now } = await submitted({ file: infectedJpeg() }, down);
      await rescanPendingProofs(db, { scanner: new FakeScanner() }, now, k);
      const row = (await db.query<{ status: string; scan_status: string; image_enc: Buffer | null; reject_reason: string }>("SELECT status, scan_status, image_enc, reject_reason FROM fallback_applications WHERE id = $1", [item.id])).rows[0]!;
      expect(row).toMatchObject({ status: "rejected", scan_status: "infected", image_enc: null });
      expect(row.reject_reason).toContain("virus");
      expect((await fallbackQueue(db, k)).some((q) => q.id === item.id)).toBe(false);
      const again = await fallbackResubmit(db, { ...i, applicationToken: token, file: jpeg("clean copy") }, {}, new Date(now.getTime() + 60_000), { delivery: new Capture(), scanner: new FakeScanner() }, k);
      expect(again.status).toBe("pending_review");
    });
    it("an infected resubmission is refused too", async () => {
      const { i, item, token, now } = await submitted();
      await fallbackDecide(db, { applicationId: item.id, adminId: await makeAdmin(db), decision: "reject", reason: "blurry" }, {}, now, k);
      await expect(fallbackResubmit(db, { ...i, applicationToken: token, file: infectedJpeg() }, {}, new Date(now.getTime() + 60_000), { delivery: new Capture(), scanner: new FakeScanner() }, k)).rejects.toMatchObject({ code: "invalid_input" });
    });
  });
});
