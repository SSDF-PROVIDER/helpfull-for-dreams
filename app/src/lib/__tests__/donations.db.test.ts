import { afterAll, describe, expect, it } from "vitest";
import { verifyChain } from "../audit";
import { cancelDonation, confirmDonation, confirmDonationFromStatement, donationReceipt, findUnconfirmedByReference, listDonations, recordDonation, validateDonation } from "../donations";
import type { RecordInput } from "../donations";
import { poolSummary, sourceBalances, verifyLedger } from "../ledger";
import { destroyPersonData } from "../personal-data";
import { withTransaction } from "../tx";
import { hasDb, k, testPool } from "./helpers";
import { expectTruncateRefused } from "./truncate-helper";
import { makeStaff } from "./students-helper";

let n = 0;
const utr = () => `UTR${Date.now().toString(36).toUpperCase()}${n++}`;
const NOW = new Date("2026-12-05T06:00:00Z");
const input = (recordedBy: string, over: Partial<RecordInput> = {}): RecordInput => ({
  recordedBy, donor: { name: "Lakshmi Narayanan", pan: null, email: "donor@example.org" }, amountPaise: 25_000_00, mode: "neft",
  bankReference: utr(), receivedOn: "2026-12-04", ...over,
});

describe("donation input", () => {
  it("names each mistake", () => {
    const problems = validateDonation({ donor: { name: "A", pan: "bad", email: "x" }, amountPaise: 0, mode: "cash" as never, bankReference: "a b", receivedOn: "2026-12-06" }, NOW);
    expect(problems.map((p) => p.split(":")[0])).toEqual(["donor name", "PAN", "email", "amount", "mode", "bank reference", "date received"]);
    expect(validateDonation({ donor: { name: "Lakshmi", pan: "abcde1234f" }, amountPaise: 1, mode: "upi", bankReference: " 123456789012 ", receivedOn: "2026-12-05" }, NOW)).toEqual([]);
  });
});

describe.skipIf(!hasDb)("donations: record, confirm and receipt (#59)", () => {
  const db = testPool();
  afterAll(() => db.end());
  const sponsors = async () => [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")] as const;

  it("an unconfirmed donation is not in the pool; a second person's confirmation puts it there", async () => {
    const [a, b] = await sponsors();
    const before = await poolSummary(db);
    const { id, ref } = await recordDonation(db, input(a), NOW, k);
    expect(ref).toMatch(/^TOP-2026-\d{4,}$/);
    let now = await poolSummary(db);
    expect(now.availablePaise).toBe(before.availablePaise);
    expect(now.donationsUnconfirmedPaise - before.donationsUnconfirmedPaise).toBe(25_000_00);

    await confirmDonation(db, { id, confirmedBy: b }, NOW, k);
    now = await poolSummary(db);
    expect(now.availablePaise - before.availablePaise).toBe(25_000_00);
    expect(now.donationsUnconfirmedPaise).toBe(before.donationsUnconfirmedPaise);
    expect(await sourceBalances(db, "donation", id)).toEqual({ sponsor_funds: -25_000_00, trust_bank: 25_000_00 });
    expect(await verifyLedger(db)).toMatchObject({ ok: true });
    expect(await verifyChain(db)).toMatchObject({ ok: true });
  });

  it("the person who recorded it cannot confirm it (and the database refuses it too)", async () => {
    const [a] = await sponsors();
    const { id } = await recordDonation(db, input(a), NOW, k);
    await expect(confirmDonation(db, { id, confirmedBy: a }, NOW, k)).rejects.toMatchObject({ code: "same_person" });
    await expect(db.query("UPDATE donations SET status = 'confirmed', confirmed_via = 'person', confirmed_by = recorded_by, confirmed_at = now() WHERE id = $1", [id])).rejects.toThrow(/check constraint/);
    // What was received never changes, and a donation is never deleted, not even all at once.
    await expect(db.query("UPDATE donations SET amount_paise = amount_paise + 1 WHERE id = $1", [id])).rejects.toThrow(/cannot be changed/);
    await expect(db.query("DELETE FROM donations WHERE id = $1", [id])).rejects.toThrow(/never deleted/);
    await expectTruncateRefused(db, "donations");
  });

  it("the same bank reference twice is rejected, whatever the case or spaces", async () => {
    const [a] = await sponsors();
    const ref = utr();
    await recordDonation(db, input(a, { bankReference: ref }), NOW, k);
    const before = await poolSummary(db);
    await expect(recordDonation(db, input(a, { bankReference: ` ${ref.toLowerCase()} ` }), NOW, k)).rejects.toMatchObject({ code: "duplicate_reference", status: 409 });
    expect(await poolSummary(db)).toEqual(before); // nothing was posted
  });

  it("two sponsors recording the same reference at the same moment: only one is kept", async () => {
    const [a, b] = await sponsors();
    const ref = utr();
    const r = await Promise.allSettled([recordDonation(db, input(a, { bankReference: ref }), NOW, k), recordDonation(db, input(b, { bankReference: ref }), NOW, k)]);
    expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
  });

  it("a matching statement line confirms it without a second person", async () => {
    const [a] = await sponsors();
    const ref = utr();
    const { id } = await recordDonation(db, input(a, { bankReference: ref }), NOW, k);
    const found = await findUnconfirmedByReference(db, ref.toLowerCase());
    expect(found).toEqual({ id, amountPaise: 25_000_00, receivedOn: "2026-12-04" });
    await withTransaction(db, (c) => confirmDonationFromStatement(c, { id, statementLineId: "line-1" }, NOW, k));
    expect(await findUnconfirmedByReference(db, ref)).toBeNull();
    await expect(confirmDonation(db, { id, confirmedBy: (await sponsors())[1] }, NOW, k)).rejects.toMatchObject({ code: "not_unconfirmed" });
  });

  it("a mistaken entry is cancelled with a reason; the ledger entry is reversed and the reference can be used again", async () => {
    const [a, b] = await sponsors();
    const ref = utr();
    const before = await poolSummary(db);
    const { id } = await recordDonation(db, input(a, { bankReference: ref, amountPaise: 2_500_00 }), NOW, k);
    await expect(cancelDonation(db, { id, cancelledBy: b, reason: "" }, NOW, k)).rejects.toMatchObject({ code: "invalid" });
    await cancelDonation(db, { id, cancelledBy: b, reason: "Typed the wrong amount" }, NOW, k);
    expect(await poolSummary(db)).toEqual(before);
    expect(await sourceBalances(db, "donation", id)).toEqual({});
    await expect(confirmDonation(db, { id, confirmedBy: b }, NOW, k)).rejects.toMatchObject({ code: "not_unconfirmed" });
    await recordDonation(db, input(a, { bankReference: ref }), NOW, k);
  });

  it("other sponsors are asked to confirm; the one who recorded it is not", async () => {
    const [a, b] = await sponsors();
    const { ref } = await recordDonation(db, input(a, { amountPaise: 1_234_50 }), NOW, k);
    const inbox = async (p: string) => (await db.query<{ vars: { ref: string; amount: string } }>("SELECT vars FROM notifications WHERE person_id = $1 AND template = 'donation.to_confirm'", [p])).rows.map((r) => r.vars);
    expect(await inbox(b)).toContainEqual({ ref, amount: "1,234.50" });
    expect(await inbox(a)).toEqual([]);
  });

  it("lists donations with the donor's name, and says who may confirm", async () => {
    const [a, b] = await sponsors();
    const { id } = await recordDonation(db, input(a), NOW, k);
    const mine = (await listDonations(db, a, { status: "unconfirmed" }, k)).find((d) => d.id === id)!;
    expect(mine).toMatchObject({ donorName: "Lakshmi Narayanan", amountPaise: 25_000_00, status: "unconfirmed", canConfirm: false });
    expect((await listDonations(db, b, {}, k)).find((d) => d.id === id)).toMatchObject({ canConfirm: true });
  });

  it("the same donor (by PAN) is one person across donations", async () => {
    const [a] = await sponsors();
    const pan = `ABCDE${String(Date.now()).slice(-4)}F`;
    const one = await recordDonation(db, input(a, { donor: { name: "R Kumar", pan } }), NOW, k);
    const two = await recordDonation(db, input(a, { donor: { name: "R. Kumar", pan: pan.toLowerCase() } }), NOW, k);
    const { rows } = await db.query<{ donor_person_id: string }>("SELECT donor_person_id FROM donations WHERE id = ANY($1)", [[one.id, two.id]]);
    expect(new Set(rows.map((r) => r.donor_person_id)).size).toBe(1);
  });

  it("a receipt is issued only for a confirmed donation, with the 80G wording only when registered", async () => {
    const [a, b] = await sponsors();
    const { id, ref } = await recordDonation(db, input(a, { amountPaise: 12_500_00, donor: { name: "Meena (Trust)", pan: "AAAPM1234Q", address: "12 Gandhi Road, Erode" } }), NOW, k);
    const issuer = { name: "SSDF Trust", pan: "AAATS1234Q" };
    await expect(donationReceipt(db, id, issuer, k)).rejects.toMatchObject({ code: "not_confirmed" });
    await confirmDonation(db, { id, confirmedBy: b }, NOW, k);

    const plain = await donationReceipt(db, id, issuer, k);
    expect(plain.filename).toBe(`${ref}.pdf`);
    const text = plain.pdf.toString("latin1");
    expect(text.startsWith("%PDF-")).toBe(true);
    for (const s of [ref, "Meena \\(Trust\\)", "AAAPM1234Q", "Rs 12,500", "Rupees Twelve Thousand Five Hundred only", "12 Gandhi Road, Erode"]) expect(text).toContain(s);
    expect(text).not.toContain("80G");
    expect((await donationReceipt(db, id, { ...issuer, registration80G: "AAATS1234QF20241" }, k)).pdf.toString("latin1")).toContain("80G registration number: AAATS1234QF20241");
  });

  it("after a donor is erased the money record stays, without the name", async () => {
    const [a, b] = await sponsors();
    const { id } = await recordDonation(db, input(a), NOW, k);
    await confirmDonation(db, { id, confirmedBy: b }, NOW, k);
    const donor = (await db.query<{ donor_person_id: string }>("SELECT donor_person_id FROM donations WHERE id = $1", [id])).rows[0]!.donor_person_id;
    await destroyPersonData(db, donor);
    expect((await listDonations(db, a, {}, k)).find((d) => d.id === id)).toMatchObject({ donorName: null, amountPaise: 25_000_00, status: "confirmed" });
    await expect(donationReceipt(db, id, { name: "SSDF" }, k)).rejects.toMatchObject({ code: "not_found" });
  });
});
