import { afterAll, describe, expect, it } from "vitest";
import { cardSignupStart } from "../card-signup";
import { proofSignupVerify, signupYears } from "../fallback";
import { statusFor } from "../lifecycle";
import { CardReaderBusy } from "../id-card";
import type { CardCheck } from "../id-card";
import { findPersonByLookup, getField } from "../personal-data";
import { FakeScanner } from "../virus-scan";
import { infectedJpeg, jpeg } from "./files";
import { hasDb, k, testPool, uid } from "./helpers";
import { Capture, PASSWORD, freshMobile, ip } from "./students-helper";

const FITS: CardCheck = { problems: [], flags: [], look: null };

describe.skipIf(!hasDb)("signing up with an ID card that is read first (8e)", () => {
  const db = testPool();
  afterAll(() => db.end());
  const roll = () => `T${uid().replace(/[^A-Za-z0-9]/g, "")}`.toUpperCase();
  const input = (over = {}) => ({ studentId: roll(), name: "New Admission", passingYear: 2029, mobile: freshMobile(), email: `${uid().toLowerCase()}@example.org`, password: PASSWORD, proofType: "id_card", file: jpeg("front"), back: jpeg("the back, with an address"), ...over });

  it("a card that fits gets a code, the code opens the account, and the back is stored nowhere", async () => {
    const i = input(), d = new Capture(), now = new Date();
    const r = await cardSignupStart(db, i, { ip: ip() }, now, { delivery: d, scanner: new FakeScanner(), readCard: async () => FITS }, k);
    if (r.status !== "otp_sent") throw new Error(r.status);
    const v = await proofSignupVerify(db, { applicationToken: r.applicationToken, code: d.code("email", i.email) }, {}, now, k);
    expect(v).toMatchObject({ ok: true, joined: true });
    const row = (await db.query<{ n: number; sha: string }>("SELECT count(*)::int AS n, min(image_sha256) AS sha FROM fallback_applications WHERE person_id = $1", [(v as { personId: string }).personId])).rows[0]!;
    expect(row.n).toBe(1);
    const { sha256Hex } = await import("../file-check");
    expect(row.sha).toBe(sha256Hex(i.file));
  });
  it("something that is not the college's card gets no code and creates nothing; what was wrong is logged without the student's details", async () => {
    const i = input(), d = new Capture(), address = ip();
    const r = await cardSignupStart(db, i, { ip: address }, new Date(), { delivery: d, scanner: new FakeScanner(), readCard: async () => ({ ...FITS, problems: ["barcode", "back"] }) }, k);
    expect(r).toEqual({ status: "card_refused", problems: ["barcode", "back"] });
    expect(d.messages).toHaveLength(0);
    expect(await findPersonByLookup(db, "student_id", i.studentId, k)).toBeNull();
    expect((await db.query("SELECT entity_id FROM audit_events WHERE action = 'fallback.card_refused' AND ip = $1", [address])).rows).toEqual([{ entity_id: "unknown" }]);
  });
  it("one student ID, one account, however it was typed", async () => {
    const id = roll(), d = new Capture(), now = new Date(), deps = { delivery: d, scanner: new FakeScanner(), readCard: async () => FITS };
    const first = input({ studentId: `${id.slice(0, 3)}-${id.slice(3).toLowerCase()}` });
    const r = await cardSignupStart(db, first, { ip: ip() }, now, deps, k);
    if (r.status !== "otp_sent") throw new Error(r.status);
    const v = await proofSignupVerify(db, { applicationToken: r.applicationToken, code: d.code("email", first.email) }, {}, now, k);
    if (!v.ok || !v.joined) throw new Error("not joined");
    expect(await getField(db, v.personId, "student_id", k)).toBe(id);
    expect(await cardSignupStart(db, input({ studentId: `${id.slice(0, 2)}.${id.slice(2)}` }), { ip: ip() }, now, deps, k)).toEqual({ status: "not_available" });
  });
  it("the student ID is the barcode's: a typed ID that differs is shown to fix, with no code sent and nothing kept", async () => {
    const id = roll(), d = new Capture(), now = new Date();
    const deps = { delivery: d, scanner: new FakeScanner(), readCard: async () => ({ ...FITS, rollNumbers: [id] }) };
    expect(await cardSignupStart(db, input({ studentId: roll() }), { ip: ip() }, now, deps, k)).toEqual({ status: "check_id", onCard: id });
    expect(d.messages).toHaveLength(0);
    expect(await findPersonByLookup(db, "student_id", id, k)).toBeNull();
    const i = input({ studentId: `${id.slice(0, 2)}-${id.slice(2).toLowerCase()}` }); // the same ID, typed with a dash and small letters
    const r = await cardSignupStart(db, i, { ip: ip() }, now, deps, k);
    if (r.status !== "otp_sent") throw new Error(r.status);
    const v = await proofSignupVerify(db, { applicationToken: r.applicationToken, code: d.code("email", i.email) }, {}, now, k);
    if (!v.ok || !v.joined) throw new Error("not joined");
    expect(await getField(db, v.personId, "student_id", k)).toBe(id);
    // Two different roll numbers on one card: not read as the college's card.
    expect(await cardSignupStart(db, input({ studentId: id }), { ip: ip() }, now, { ...deps, readCard: async () => ({ ...FITS, rollNumbers: [id, roll()] }) }, k))
      .toEqual({ status: "card_refused", problems: ["barcode"] });
  });
  it("a second sign-up with a card whose ID already has an account creates nothing, flags the holder and tells sponsors and admins once a day", async () => {
    const id = roll(), d = new Capture(), now = new Date();
    const deps = { delivery: d, scanner: new FakeScanner(), readCard: async () => ({ ...FITS, rollNumbers: [id] }) };
    const first = input({ studentId: id });
    const r = await cardSignupStart(db, first, { ip: ip() }, now, deps, k);
    if (r.status !== "otp_sent") throw new Error(r.status);
    const v = await proofSignupVerify(db, { applicationToken: r.applicationToken, code: d.code("email", first.email) }, {}, now, k);
    if (!v.ok || !v.joined) throw new Error("not joined");
    const alerts = async () => (await db.query<{ n: number }>("SELECT count(*)::int AS n FROM notifications WHERE template = 'signup.second_attempt' AND dedupe_key = $1",
      [`signup.second_attempt:${v.personId}:${now.toISOString().slice(0, 10)}`])).rows[0]!.n;
    const staff = (await db.query<{ n: number }>("SELECT count(DISTINCT person_id)::int AS n FROM users WHERE role IN ('sponsor','admin') AND status = 'active'")).rows[0]!.n;
    const second = input({ studentId: id });
    expect(await cardSignupStart(db, second, { ip: ip() }, now, deps, k)).toEqual({ status: "not_available" });
    expect(await cardSignupStart(db, input({ studentId: id }), { ip: ip() }, now, deps, k)).toEqual({ status: "not_available" });
    expect(d.messages.filter((m) => m.to === second.email)).toHaveLength(0);
    expect((await db.query("SELECT reason FROM student_flags WHERE person_id = $1", [v.personId])).rows).toEqual([{ reason: "second_signup" }]);
    expect(await alerts()).toBe(staff);
    expect((await db.query<{ n: number }>("SELECT count(*)::int AS n FROM audit_events WHERE action = 'signup.second_attempt' AND entity_id = $1", [v.personId])).rows[0]!.n).toBe(2);
  });
  it("a passing year whose account would already be expired is refused before the card is read, naming the years allowed (#151)", async () => {
    const now = new Date(), years = await signupYears(db, now);
    expect(await statusFor(db, years.min, now)).not.toBe("expired"); // the oldest year allowed can still claim...
    expect(await statusFor(db, years.min - 1, now)).toBe("expired"); // ...and one year older could not
    let read = 0;
    const deps = { delivery: new Capture(), scanner: new FakeScanner(), readCard: async () => { read++; return FITS; } };
    await expect(cardSignupStart(db, input({ passingYear: years.min - 1 }), { ip: ip() }, now, deps, k))
      .rejects.toMatchObject({ code: "invalid_input", details: [`passing year must be from ${years.min} to ${years.max}`] });
    await expect(cardSignupStart(db, input({ passingYear: years.max + 1 }), { ip: ip() }, now, deps, k)).rejects.toMatchObject({ code: "invalid_input" });
    expect(read).toBe(0);
    expect((await cardSignupStart(db, input({ passingYear: years.min }), { ip: ip() }, now, deps, k)).status).toBe("otp_sent");
  });
  it("a typed year that is not the batch end on the card is asked about first; confirmed, it goes ahead and the sponsor still sees it (#151)", async () => {
    const i = input({ passingYear: 2028 }), d = new Capture(), now = new Date();
    const deps = { delivery: d, scanner: new FakeScanner(), readCard: async () => ({ ...FITS, flags: ["typed_year" as const], batchEnds: [2027] }) };
    expect(await cardSignupStart(db, i, { ip: ip() }, now, deps, k)).toEqual({ status: "check_year", typed: 2028, onCard: [2027] });
    expect(d.messages).toHaveLength(0); // no code sent, nothing kept
    expect(await db.query("SELECT 1 FROM fallback_applications WHERE image_sha256 = encode(sha256($1), 'hex')", [i.file])).toMatchObject({ rows: [] });
    const r = await cardSignupStart(db, { ...i, yearConfirmed: true }, { ip: ip() }, now, deps, k);
    if (r.status !== "otp_sent") throw new Error(r.status);
    const flags = (await db.query<{ card_flags: string[] }>("SELECT card_flags FROM fallback_applications WHERE image_sha256 = encode(sha256($1), 'hex')", [i.file])).rows[0]!.card_flags;
    expect(flags).toContain("typed_year");
    // A card whose years could not be read asks nothing: the difference is only noted, as before.
    const unread = await cardSignupStart(db, input({ passingYear: 2028 }), { ip: ip() }, now, { ...deps, readCard: async () => ({ ...FITS, flags: ["typed_year" as const] }) }, k);
    expect(unread.status).toBe("otp_sent");
  });
  it("an infected back is refused before the card is read; a full queue says try again", async () => {
    let read = 0;
    await expect(cardSignupStart(db, input({ back: infectedJpeg() }), { ip: ip() }, new Date(), { delivery: new Capture(), scanner: new FakeScanner(), readCard: async () => { read++; return FITS; } }, k)).rejects.toMatchObject({ code: "invalid_input" });
    expect(read).toBe(0);
    expect(await cardSignupStart(db, input(), { ip: ip() }, new Date(), { delivery: new Capture(), scanner: new FakeScanner(), readCard: async () => { throw new CardReaderBusy(); } }, k)).toEqual({ status: "busy" });
  });
});
