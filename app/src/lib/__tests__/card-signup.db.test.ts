import { afterAll, describe, expect, it } from "vitest";
import { cardSignupStart } from "../card-signup";
import { proofSignupVerify } from "../fallback";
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
  it("a card that does not fit gets no code and creates nothing; what was wrong is logged without the student's details", async () => {
    const i = input(), d = new Capture(), address = ip();
    const r = await cardSignupStart(db, i, { ip: address }, new Date(), { delivery: d, scanner: new FakeScanner(), readCard: async () => ({ ...FITS, problems: ["student_id", "name"] }) }, k);
    expect(r).toEqual({ status: "card_refused", problems: ["student_id", "name"] });
    expect(d.messages).toHaveLength(0);
    expect(await findPersonByLookup(db, "student_id", i.studentId, k)).toBeNull();
    expect((await db.query("SELECT entity_id FROM audit_events WHERE action = 'fallback.card_refused' AND ip = $1", [address])).rows).toEqual([{ entity_id: "unknown" }]);
  });
  it("one card, one account: the ID is stored as on the barcode, however it was typed", async () => {
    const id = roll(), d = new Capture(), now = new Date(), deps = { delivery: d, scanner: new FakeScanner(), readCard: async () => FITS };
    const first = input({ studentId: `${id.slice(0, 3)}-${id.slice(3).toLowerCase()}` });
    const r = await cardSignupStart(db, first, { ip: ip() }, now, deps, k);
    if (r.status !== "otp_sent") throw new Error(r.status);
    const v = await proofSignupVerify(db, { applicationToken: r.applicationToken, code: d.code("email", first.email) }, {}, now, k);
    if (!v.ok || !v.joined) throw new Error("not joined");
    expect(await getField(db, v.personId, "student_id", k)).toBe(id);
    expect(await cardSignupStart(db, input({ studentId: `${id.slice(0, 2)}.${id.slice(2)}` }), { ip: ip() }, now, deps, k)).toEqual({ status: "not_available" });
  });
  it("an infected back is refused before the card is read; a full queue says try again", async () => {
    let read = 0;
    await expect(cardSignupStart(db, input({ back: infectedJpeg() }), { ip: ip() }, new Date(), { delivery: new Capture(), scanner: new FakeScanner(), readCard: async () => { read++; return FITS; } }, k)).rejects.toMatchObject({ code: "invalid_input" });
    expect(read).toBe(0);
    expect(await cardSignupStart(db, input(), { ip: ip() }, new Date(), { delivery: new Capture(), scanner: new FakeScanner(), readCard: async () => { throw new CardReaderBusy(); } }, k)).toEqual({ status: "busy" });
  });
});
