import { UPLOAD, detectMime } from "../file-check";
import { infectedJpeg, jpeg } from "./files";
import { FakeScanner } from "../virus-scan";
import type { Scanner } from "../virus-scan";
import { sha256Hex } from "../file-check";
import { destroyPersonData } from "../personal-data";
import { afterAll, describe, expect, it } from "vitest";
import { verifyChain } from "../audit";
import { FALLBACK, FallbackError, fallbackDecide, fallbackImage, fallbackQueue, fallbackResubmit, fallbackStart, fallbackStatus, fallbackVerify, joinedWithCard, ownCard, proofSignupVerify, signupRecord, signupYears, purgeExpiredProofs, rescanPendingProofs, yearProblem } from "../fallback";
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
    studentId: uid(), name: "New Admission", passingYear: 2029, mobile: freshMobile(), email: `${uid().toLowerCase()}@example.org`, password: PASSWORD, proofType: "id_card", file: JPEG(), ...over,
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

  it("an email is required: codes and messages reach the student by email (no SMS)", async () => {
    await expect(fallbackStart(db, input({ email: "" }), { ip: ip() }, new Date(), { delivery: new Capture() }, k))
      .rejects.toMatchObject({ code: "invalid_input", details: ["email is required"] });
  });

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
    const admin = await makeAdmin(db); // an admin before the proof arrives is told it is waiting (#79)
    const { i, item, now } = await submitted();
    const told = async (personId: string, template: string) => (await db.query("SELECT 1 FROM notifications WHERE person_id = $1 AND template = $2", [personId, template])).rows.length;
    expect(await told(admin, "admin.signup_proof")).toBe(1);
    await fallbackDecide(db, { applicationId: item.id, adminId: admin, decision: "approve" }, {}, now, k);
    const login = await studentLogin(db, { studentId: i.studentId, password: PASSWORD }, { ip: ip() }, mins(now, 1), k);
    expect(login.ok).toBe(true);
    if (!login.ok) return;
    expect(await rolesOf(db, login.personId)).toEqual(["student"]);
    expect((await db.query("SELECT status, source, passing_year FROM students WHERE person_id = $1", [login.personId])).rows[0]).toEqual({ status: "active", source: "fallback", passing_year: 2029 });
    expect(await getField(db, login.personId, "name", k)).toBe("New Admission");
    expect(await resolveSession(db, login.token, mins(now, 1))).toMatchObject({ roles: ["student"] });
    expect(await told(login.personId, "account.activated")).toBe(1); // they waited for a person, so they are told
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

  it("a resubmission with a new email needs a new code, as the code goes by email", async () => {
    const { i, item, token, now } = await submitted();
    await fallbackDecide(db, { applicationId: item.id, adminId: await makeAdmin(db), decision: "reject", reason: "Blurred" }, {}, now, k);
    const email = `${uid().toLowerCase()}@example.org`;
    const d = new Capture();
    expect(await fallbackResubmit(db, { ...i, email, applicationToken: token }, {}, mins(now, 5), { delivery: d }, k)).toEqual({ status: "otp_sent" });
    expect((await fallbackVerify(db, { applicationToken: token, code: d.code("email", email) }, {}, mins(now, 6), k)).ok).toBe(true);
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

  describe("signing up with an ID card: no list and no admin approval", () => {
    async function begin(over: Partial<FallbackInput> = {}, scanner: Scanner = new FakeScanner(), now = new Date()) {
      const d = new Capture(); const i = input(over);
      const r = await fallbackStart(db, i, { ip: ip() }, now, { delivery: d, scanner }, k);
      if (r.status !== "otp_sent") throw new Error(`start: ${r.status}`);
      return { i, d, now, token: r.applicationToken, code: () => d.code("email", i.email) };
    }
    async function joined(over: Partial<FallbackInput> = {}, scanner: Scanner = new FakeScanner()) {
      const b = await begin(over, scanner);
      const r = await proofSignupVerify(db, { applicationToken: b.token, code: b.code() }, {}, b.now, k);
      if (!r.ok || !r.joined) throw new Error("did not join");
      return { ...b, session: r.token, personId: r.personId, card: (await joinedWithCard(db, 500, k)).find((c) => c.studentId === b.i.studentId)! };
    }

    it("the right code opens the account and signs the student in, and no admin is asked", async () => {
      const admin = await makeAdmin(db);
      const { i, now, session, personId } = await joined();
      expect(await resolveSession(db, session, mins(now, 1))).toMatchObject({ personId, roles: ["student"] });
      expect((await db.query("SELECT status, source, passing_year FROM students WHERE person_id = $1", [personId])).rows[0]).toEqual({ status: "active", source: "fallback", passing_year: 2029 });
      expect(await getField(db, personId, "name", k)).toBe("New Admission");
      expect((await studentLogin(db, { studentId: i.studentId, password: PASSWORD }, { ip: ip() }, mins(now, 1), k)).ok).toBe(true);
      expect((await fallbackQueue(db, k)).some((q) => q.entered.studentId === i.studentId)).toBe(false);
      expect((await db.query("SELECT 1 FROM notifications WHERE person_id = $1", [admin])).rows).toHaveLength(0);
      expect(await verifyChain(db)).toMatchObject({ ok: true });
    });
    it("a wrong code opens nothing, and a code works once", async () => {
      const { i, token, now, code } = await begin();
      const wrong = code() === "000000" ? "111111" : "000000";
      expect(await proofSignupVerify(db, { applicationToken: token, code: wrong }, {}, now, k)).toEqual({ ok: false });
      expect((await studentLogin(db, { studentId: i.studentId, password: PASSWORD }, { ip: ip() }, now, k)).ok).toBe(false);
      expect(await proofSignupVerify(db, { applicationToken: token, code: code() }, {}, now, k)).toMatchObject({ ok: true, joined: true });
      expect(await proofSignupVerify(db, { applicationToken: token, code: code() }, {}, now, k)).toEqual({ ok: false });
    });
    it("a sign-up that was never confirmed can be started again, for example after a mistyped email; the first code then opens nothing", async () => {
      const first = await begin();
      const second = await begin({ studentId: first.i.studentId }, new FakeScanner(), mins(first.now, 2));
      expect(await proofSignupVerify(db, { applicationToken: first.token, code: first.code() }, {}, second.now, k)).toEqual({ ok: false });
      const r = await proofSignupVerify(db, { applicationToken: second.token, code: second.code() }, {}, second.now, k);
      expect(r).toMatchObject({ ok: true, joined: true });
      if (r.ok && r.joined) expect(await getField(db, r.personId, "email", k)).toBe(second.i.email);
    });
    it("a student ID that already has an account is refused", async () => {
      const { i } = await joined();
      expect(await fallbackStart(db, input({ studentId: i.studentId }), { ip: ip() }, new Date(), { delivery: new Capture() }, k)).toEqual({ status: "not_available" });
    });
    it("an application an admin sent back goes to the admin again: starting over or a new email does not skip them", async () => {
      const { i, item, token, now } = await submitted();
      await fallbackDecide(db, { applicationId: item.id, adminId: await makeAdmin(db), decision: "reject", reason: "not your card" }, {}, now, k);
      expect(await fallbackStart(db, { ...i, file: JPEG() }, { ip: ip() }, mins(now, 1), { delivery: new Capture() }, k)).toEqual({ status: "already_submitted" });
      const d = new Capture(); const email = `${uid().toLowerCase()}@example.org`;
      expect(await fallbackResubmit(db, { ...i, email, applicationToken: token }, {}, mins(now, 5), { delivery: d }, k)).toEqual({ status: "otp_sent" });
      expect(await proofSignupVerify(db, { applicationToken: token, code: d.code("email", email) }, {}, mins(now, 6), k)).toEqual({ ok: true, joined: false });
      expect((await fallbackQueue(db, k)).some((q) => q.entered.studentId === i.studentId)).toBe(true);
    });
    it("an admin can open the card of a student who joined, audited, until it is deleted", async () => {
      const { card, now } = await joined();
      const admin = await makeAdmin(db);
      expect((await fallbackImage(db, { applicationId: card.id, adminId: admin }, {}, k)).mime).toBe("image/jpeg");
      expect((await db.query("SELECT 1 FROM audit_events WHERE action = 'view' AND actor_person_id = $1 AND entity_id = $2", [admin, card.id])).rows).toHaveLength(1);
      await purgeExpiredProofs(db, hours(now, 24 * 365 + 1), k);
      await expect(fallbackImage(db, { applicationId: card.id, adminId: admin }, {}, k)).rejects.toMatchObject({ code: "not_viewable" });
      expect((await joinedWithCard(db, 500, k)).some((c) => c.id === card.id)).toBe(false);
    });
    it("a student sees their own sign-up details and card, never another student's, until the card is deleted", async () => {
      const file = JPEG("my own card");
      const me = await joined({ file }), other = await joined();
      expect(await signupRecord(db, me.personId)).toMatchObject({ passingYear: 2029, card: { mime: "image/jpeg", scanStatus: "clean" } });
      expect((await ownCard(db, me.personId, k))!.bytes.equals(file)).toBe(true);
      expect((await ownCard(db, other.personId, k))!.bytes.equals(file)).toBe(false);
      await purgeExpiredProofs(db, hours(me.now, 24 * 365 + 1), k);
      expect(await ownCard(db, me.personId, k)).toBeNull();
      expect((await signupRecord(db, me.personId))!.card).toBeNull();
      const fromList = await makeStudent(db);
      expect(await ownCard(db, (await findPersonByLookup(db, "student_id", fromList.id, k))!, k)).toBeNull();
    });
    it("scanner down: the student still joins, the card cannot be opened yet, and a virus found later removes only the card", async () => {
      const down = new FakeScanner(); down.down = true;
      const { i, card, now } = await joined({ file: infectedJpeg() }, down);
      expect(card.scanStatus).toBe("pending");
      await expect(fallbackImage(db, { applicationId: card.id, adminId: await makeAdmin(db) }, {}, k)).rejects.toMatchObject({ code: "not_scanned" });
      await rescanPendingProofs(db, { scanner: new FakeScanner() }, now, k);
      expect((await db.query("SELECT status, scan_status, image_enc FROM fallback_applications WHERE id = $1", [card.id])).rows[0]).toEqual({ status: "approved", scan_status: "infected", image_enc: null });
      expect((await studentLogin(db, { studentId: i.studentId, password: PASSWORD }, { ip: ip() }, mins(now, 1), k)).ok).toBe(true);
    });
    it("a passing year far in the future is refused: nobody checks it, and it decides how long someone can claim", async () => {
      const years = await signupYears(db, new Date()); // read first: awaiting inside expect() would leave the refusal unwatched
      await expect(begin({ passingYear: new Date().getUTCFullYear() + FALLBACK.maxYearsAhead + 1 })).rejects.toMatchObject({ code: "invalid_input", details: [yearProblem(years)] });
    });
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
    it("a proof found infected BEFORE the mobile code was entered cannot be resubmitted without a code", async () => {
      const down = new FakeScanner(); down.down = true;
      const d = new Capture();
      const i = input({ file: infectedJpeg() });
      const now = new Date();
      const start = await fallbackStart(db, i, { ip: ip() }, now, { delivery: d, scanner: down }, k);
      if (start.status !== "otp_sent") throw new Error("start");
      await rescanPendingProofs(db, { scanner: new FakeScanner() }, now, k); // virus found; the code was never entered
      const again = await fallbackResubmit(db, { ...i, applicationToken: start.applicationToken, file: jpeg("clean copy") }, {}, mins(now, 2), { delivery: d, scanner: new FakeScanner() }, k);
      expect(again.status).toBe("otp_sent"); // a code is required: the number was never confirmed
      expect((await fallbackQueue(db, k)).some((q) => q.entered.studentId === i.studentId)).toBe(false); // and nothing reaches the admin yet
    });
    it("a rescan changes only the picture it scanned: a new picture sent in the meantime is left alone", async () => {
      const down = new FakeScanner(); down.down = true;
      const { i, item, token, now } = await submitted({}, down);
      const racing: Scanner = {
        scan: async () => {
          await fallbackDecide(db, { applicationId: item.id, adminId: await makeAdmin(db), decision: "reject", reason: "blurry" }, {}, now, k);
          await fallbackResubmit(db, { ...i, applicationToken: token, file: jpeg("second picture") }, {}, mins(now, 1), { delivery: new Capture(), scanner: down }, k);
          return { status: "clean" };
        },
      };
      await rescanPendingProofs(db, { scanner: racing }, mins(now, 2), k);
      const row = (await db.query<{ scan_status: string; status: string }>("SELECT scan_status, status FROM fallback_applications WHERE id = $1", [item.id])).rows[0]!;
      expect(row).toEqual({ scan_status: "pending", status: "pending_review" }); // the second picture was never scanned, so it is still waiting
      await expect(fallbackDecide(db, { applicationId: item.id, adminId: await makeAdmin(db), decision: "approve" }, {}, mins(now, 3), k)).rejects.toMatchObject({ code: "not_scanned" });
    });
    it("an infected sign-up proof is logged by its fingerprint, with the address it came from", async () => {
      const bad = infectedJpeg(), address = ip();
      await expect(fallbackStart(db, input({ file: bad }), { ip: address }, new Date(), { delivery: new Capture(), scanner: new FakeScanner() }, k)).rejects.toMatchObject({ code: "invalid_input" });
      const rows = (await db.query<{ action: string; ip: string }>("SELECT action, ip FROM audit_events WHERE entity_id = $1", [sha256Hex(bad)])).rows;
      expect(rows).toEqual([{ action: "fallback.refused_infected", ip: address }]);
    });
    it("a resubmission with an unknown token, or for an application that is not rejected, costs no virus scan", async () => {
      const scanner = new FakeScanner();
      const { i, token, now } = await submitted();
      const before = scanner.scanned;
      expect(await fallbackResubmit(db, { ...i, applicationToken: "no-such-token-" + uid(), file: jpeg() }, {}, now, { delivery: new Capture(), scanner }, k)).toEqual({ status: "unknown" });
      expect(await fallbackResubmit(db, { ...i, applicationToken: token, file: jpeg() }, {}, now, { delivery: new Capture(), scanner }, k)).toEqual({ status: "not_rejected" });
      expect(scanner.scanned).toBe(before);
    });
    it("a proof of an erased applicant does not block the rescan, and does not break or fill the admin queue", async () => {
      const down = new FakeScanner(); down.down = true;
      const { i, item } = await submitted({}, down);
      await destroyPersonData(db, (await findPersonByLookup(db, "student_id", i.studentId, k))!);
      expect(await rescanPendingProofs(db, { scanner: new FakeScanner() }, new Date(), k)).toMatchObject({ stillPending: 0, failed: 0 });
      const queue = await fallbackQueue(db, k); // must not throw because one applicant was erased
      expect(queue.some((q) => q.id === item.id)).toBe(false);
    });
    it("an infected resubmission is refused too", async () => {
      const { i, item, token, now } = await submitted();
      await fallbackDecide(db, { applicationId: item.id, adminId: await makeAdmin(db), decision: "reject", reason: "blurry" }, {}, now, k);
      await expect(fallbackResubmit(db, { ...i, applicationToken: token, file: infectedJpeg() }, {}, new Date(now.getTime() + 60_000), { delivery: new Capture(), scanner: new FakeScanner() }, k)).rejects.toMatchObject({ code: "invalid_input" });
    });
  });
});
