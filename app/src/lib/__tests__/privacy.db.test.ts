import { PDFDocument } from "pdf-lib";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { verifyChain } from "../audit";
import { cancelClaim } from "../claims";
import { verifyLedger } from "../ledger";
import { getFields, KeyDestroyedError } from "../personal-data";
import { ERASURE_GRACE_DAYS, cancelErasure, erasureState, myData, myDataPdf, requestErasure, runErasures } from "../privacy";
import { DAY_MS } from "../time";
import { paidAdvance } from "./bills-helper";
import { categoryWith, readyReimbursement, submittedClaim } from "./claim-flow-helper";
import { hasDb, k, testPool } from "./helpers";
import { resumeIfPaused } from "./payments-helper";
import { makeStudent } from "./students-helper";

describe.skipIf(!hasDb)("privacy rights: download my data and erasure (#82)", () => {
  const db = testPool();
  beforeEach(() => resumeIfPaused(db));
  afterAll(async () => { await resumeIfPaused(db); await db.end(); });
  const after = (from: Date, days: number) => new Date(from.getTime() + days * DAY_MS);
  const erasedAt = async (personId: string) => (await db.query<{ erased_at: Date | null }>("SELECT erased_at FROM students WHERE person_id = $1", [personId])).rows[0]!.erased_at;
  const audit = async (personId: string, action: string) => (await db.query("SELECT 1 FROM audit_events WHERE subject_person_id = $1 AND action = $2", [personId, action])).rows.length;

  it("download my data: details, bank (last 4), claims and payments with UTR, as JSON and as a readable PDF; each download is audited", async () => {
    // A small payment: the whole suite shares one day's payment limit (Rs 1,00,000), and other files need most of it.
    const a = await paidAdvance(db, { amountRupees: 100 });
    const d = await myData(db, a.s.personId, new Date(), k);
    expect(d.you).toMatchObject({ studentId: a.s.id, mobile: a.s.mobile });
    expect(d.you.name).toBeTruthy();
    expect(d.bankAccount?.last4).toMatch(/^\d{4}$/);
    expect(JSON.stringify(d)).not.toMatch(/accountNumber|account_number/);
    expect(d.claims.map((c) => c.ref)).toContain(a.claim.ref);
    expect(d.payments).toHaveLength(1);
    expect(d.payments[0]).toMatchObject({ claim: a.claim.ref, amountRupees: 100 });
    expect(d.payments[0]!.utr).toBeTruthy();
    expect(await audit(a.s.personId, "privacy.data_downloaded")).toBe(1);
    const pdf = await myDataPdf(d);
    expect(Buffer.from(pdf).subarray(0, 5).toString()).toBe("%PDF-");
    expect((await PDFDocument.load(pdf)).getPageCount()).toBeGreaterThanOrEqual(1);
  });

  it("with nothing open, erasure waits the grace days, then destroys the key, closes the account and keeps the audit chain valid", async () => {
    const s = await makeStudent(db);
    const t0 = new Date();
    const st = await requestErasure(db, s.personId, t0, k);
    expect(st.request).not.toBeNull();
    expect(st.check.blockers).toEqual([]);
    expect(st.carriedOutFrom!.getTime()).toBe(t0.getTime() + ERASURE_GRACE_DAYS * DAY_MS);
    // Asking twice keeps the one request.
    expect((await requestErasure(db, s.personId, after(t0, 1), k)).request!.id).toBe(st.request!.id);

    await runErasures(db, after(t0, ERASURE_GRACE_DAYS - 1), k);
    expect(await erasedAt(s.personId)).toBeNull();
    await runErasures(db, after(t0, ERASURE_GRACE_DAYS), k);
    expect(await erasedAt(s.personId)).not.toBeNull();

    await expect(getFields(db, s.personId, ["name"], k)).rejects.toBeInstanceOf(KeyDestroyedError);
    expect((await db.query("SELECT 1 FROM personal_data WHERE person_id = $1", [s.personId])).rows).toHaveLength(0);
    expect((await db.query("SELECT 1 FROM student_credentials WHERE person_id = $1", [s.personId])).rows).toHaveLength(0);
    expect((await db.query("SELECT status FROM users WHERE person_id = $1", [s.personId])).rows.map((r) => r.status)).toEqual(["deactivated"]);
    expect((await db.query("SELECT 1 FROM sessions WHERE person_id = $1 AND revoked_at IS NULL", [s.personId])).rows).toHaveLength(0);
    expect((await db.query("SELECT status FROM erasure_requests WHERE person_id = $1", [s.personId])).rows.map((r) => r.status)).toEqual(["done"]);
    expect(await audit(s.personId, "privacy.erased")).toBe(1);
    expect(await verifyChain(db)).toMatchObject({ ok: true });
    await expect(myData(db, s.personId, new Date(), k)).rejects.toMatchObject({ code: "erased" });
    await expect(requestErasure(db, s.personId, new Date(), k)).rejects.toMatchObject({ code: "erased" });
  });

  it("an open claim holds the request back, whatever the date; the student can cancel, and ask again later", async () => {
    const student = await makeStudent(db);
    await submittedClaim(db, student.personId, await categoryWith(db), "advance", 500); // submitted: open (no payment needed)
    const a = { s: student };
    const t0 = new Date();
    const st = await requestErasure(db, a.s.personId, t0, k);
    expect(st.check.blockers.join(" ")).toMatch(/still open/);
    expect(st.carriedOutFrom).toBeNull();
    await runErasures(db, after(t0, 365 * 20), k);
    expect(await erasedAt(a.s.personId)).toBeNull();
    await cancelErasure(db, a.s.personId, after(t0, 1), k);
    await expect(cancelErasure(db, a.s.personId, after(t0, 2), k)).rejects.toMatchObject({ code: "none_waiting" });
    expect((await requestErasure(db, a.s.personId, after(t0, 3), k)).request).not.toBeNull();
  });

  it("once claims are closed the records are kept for the set years after the last one closed; then erasure leaves claims and ledger intact", async () => {
    const s = await makeStudent(db);
    const cat = await categoryWith(db);
    const view = await readyReimbursement(db, s.personId, cat, 800);
    await cancelClaim(db, { claimId: view.claim.id, studentPersonId: s.personId });
    const st = await requestErasure(db, s.personId, new Date(), k);
    expect(st.check.blockers).toEqual([]);
    const until = st.check.recordsKeptUntil!;
    expect(until.getUTCFullYear() - new Date().getUTCFullYear()).toBe(st.check.keepYears);
    expect(st.carriedOutFrom).toEqual(until);

    await runErasures(db, new Date(until.getTime() - 60_000), k);
    expect(await erasedAt(s.personId)).toBeNull();
    await runErasures(db, until, k);
    expect(await erasedAt(s.personId)).not.toBeNull();
    expect((await db.query("SELECT status FROM claims WHERE id = $1", [view.claim.id])).rows[0]!.status).toBe("cancelled");
    expect(await verifyLedger(db)).toMatchObject({ ok: true });
    expect(await verifyChain(db)).toMatchObject({ ok: true });
    expect((await erasureState(db, s.personId)).erased).toBe(true);
  });
});
