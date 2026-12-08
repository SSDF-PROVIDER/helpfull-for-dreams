import { randomUUID } from "node:crypto";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { verifyChain } from "../audit";
import { checkBankDetails, submitBankDetails } from "../bank";
import { cancelClaim } from "../claims";
import { recordPayment } from "../payments";
import { runRetention } from "../retention";
import { istDate } from "../time";
import { categoryWith, readyReimbursement } from "./claim-flow-helper";
import { jpeg } from "./files";
import { hasDb, k, testPool } from "./helpers";
import { readyClaim, resumeIfPaused, scanner, utr } from "./payments-helper";
import { Capture, makeStaff, makeStudent } from "./students-helper";

describe.skipIf(!hasDb)("retention: personal data removed after its keeping period (#82)", () => {
  const db = testPool();
  beforeEach(() => resumeIfPaused(db));
  afterAll(async () => { await resumeIfPaused(db); await db.end(); });
  const yearsAfter = (d: Date, years: number, days = 0) => { const x = new Date(d); x.setUTCFullYear(x.getUTCFullYear() + years); return new Date(x.getTime() + days * 86_400_000); };
  const versionsOf = async (documentId: string) =>
    (await db.query<{ purged: boolean; has_bytes: boolean; sha256: string }>("SELECT purged_at IS NOT NULL AS purged, content_enc IS NOT NULL AS has_bytes, sha256 FROM document_versions WHERE document_id = $1", [documentId])).rows;
  const only = (persons: string[], imports: string[] = []) => ({ only: { persons, imports }, keys: k });

  it("bank details go a year after graduation once every claim is closed; last 4 digits and IFSC stay; claim files go 8 years after the claim closed", async () => {
    const s = await makeStudent(db); // passing year 2027: graduation June 2027, bank details due from June 2028
    const checker = await makeStaff(db, "sponsor");
    await submitBankDetails(db, { studentPersonId: s.personId, holderName: "Priya Sharma", accountNumber: `2${String(Date.now()).slice(-10)}`, ifsc: "SBIN0001234", proofFile: jpeg("passbook") }, {}, new Date(), { delivery: new Capture(), baseUrl: "https://ssdf.example", scanner }, k);
    const v = (await db.query<{ id: string; proof_document_id: string }>("SELECT id, proof_document_id FROM bank_account_versions WHERE student_person_id = $1", [s.personId])).rows[0]!;
    await checkBankDetails(db, { versionId: v.id, sponsorPersonId: checker, nameMatches: true }, new Date(), k);
    const view = await readyReimbursement(db, s.personId, await categoryWith(db), 300); // a draft: still open
    const claimDoc = (await db.query<{ id: string }>("SELECT id FROM documents WHERE subject_type = 'claim' AND subject_id = $1", [view.claim.id])).rows[0]!.id;

    // Before the date: nothing. After it, an open claim keeps the account.
    expect(await runRetention(db, new Date("2028-05-15T00:00:00Z"), only([s.personId]))).toMatchObject({ bankStudents: 0 });
    expect(await runRetention(db, new Date("2028-07-01T00:00:00Z"), only([s.personId]))).toMatchObject({ bankStudents: 0 });
    await cancelClaim(db, { claimId: view.claim.id, studentPersonId: s.personId });
    const closedAt = new Date();
    expect(await runRetention(db, new Date("2028-07-01T00:00:00Z"), only([s.personId]))).toMatchObject({ bankStudents: 1 });

    const b = (await db.query("SELECT status, holder_name_enc, account_number_enc, upi_id_enc, account_last4, ifsc, purged_at FROM bank_account_versions WHERE id = $1", [v.id])).rows[0]!;
    expect(b).toMatchObject({ status: "superseded", holder_name_enc: null, account_number_enc: null, upi_id_enc: null, ifsc: "SBIN0001234" });
    expect(b.account_last4).toMatch(/^\d{4}$/);
    expect(b.purged_at).not.toBeNull();
    expect((await versionsOf(v.proof_document_id)).every((x) => x.purged && !x.has_bytes && /^[0-9a-f]{64}$/.test(x.sha256))).toBe(true);
    // Removed stays removed, and the details are never put back by hand.
    await expect(db.query("UPDATE bank_account_versions SET status = 'verified' WHERE id = $1", [v.id])).rejects.toThrow();
    // A second run finds nothing more.
    expect(await runRetention(db, new Date("2028-07-02T00:00:00Z"), only([s.personId]))).toMatchObject({ bankStudents: 0, documents: 0 });

    // The claim's own file: 8 years after it closed.
    expect((await runRetention(db, yearsAfter(closedAt, 8, -1), only([s.personId]))).documents).toBe(0);
    expect((await versionsOf(claimDoc))[0]).toMatchObject({ purged: false, has_bytes: true });
    expect((await runRetention(db, yearsAfter(closedAt, 8, 1), only([s.personId]))).documents).toBe(1);
    expect((await versionsOf(claimDoc))[0]).toMatchObject({ purged: true, has_bytes: false });
    expect((await db.query("SELECT status FROM claims WHERE id = $1", [view.claim.id])).rows[0]!.status).toBe("cancelled");
    await expect(db.query("UPDATE document_versions SET scan_status = 'infected' WHERE document_id = $1", [claimDoc])).rejects.toThrow(/stays removed/);
    expect(await verifyChain(db)).toMatchObject({ ok: true });
  });

  it("a payment screenshot goes 8 years after the payment; the payment itself stays", async () => {
    const r = await readyClaim(db, { amountRupees: 100 }); // small: the suite shares one day's payment limit
    const payer = await makeStaff(db, "sponsor");
    const ref = utr();
    const { paymentId } = await recordPayment(db, { claimId: r.claim.id, paidBy: payer, utr: ref, mode: "imps", paidOn: istDate(new Date()), amountPaise: r.due, fromAccount: "Trust SB", screenshot: jpeg("screenshot") }, {}, new Date(), { scanner }, k);
    const p = (await db.query<{ screenshot_document_id: string; recorded_at: Date }>("SELECT screenshot_document_id, recorded_at FROM payments WHERE id = $1", [paymentId])).rows[0]!;

    await runRetention(db, yearsAfter(p.recorded_at, 8, -1), only([r.s.personId]));
    expect((await versionsOf(p.screenshot_document_id))[0]).toMatchObject({ purged: false });
    await runRetention(db, yearsAfter(p.recorded_at, 8, 1), only([r.s.personId]));
    expect((await versionsOf(p.screenshot_document_id))[0]).toMatchObject({ purged: true, has_bytes: false });
    expect((await db.query("SELECT utr, amount_paise FROM payments WHERE id = $1", [paymentId])).rows[0]).toMatchObject({ utr: ref, amount_paise: String(r.due) });
  });

  it("a statement line's description and reference go 8 years after the transaction; date, amount and match stay", async () => {
    const staff = await makeStaff(db, "sponsor");
    const imp = randomUUID();
    const day = istDate(new Date());
    await db.query(
      `INSERT INTO bank_statement_imports (id, file_sha256, period_from, period_to, opening_balance_paise, closing_balance_paise, lines_total, lines_new, uploaded_by, uploaded_at)
       VALUES ($1, $2, $3, $3, 0, 0, 2, 2, $4, now())`, [imp, randomUUID().replaceAll("-", "").padEnd(64, "0"), day, staff]);
    await db.query(
      `INSERT INTO bank_statement_lines (import_id, line_no, txn_date, direction, amount_paise, reference, narration, fingerprint, matched_type, matched_by, matched_at, note)
       VALUES ($1, 1, $2, 'credit', 5000, 'REF1', 'NEFT FROM PRIYA SHARMA', $3, 'unmatched', NULL, NULL, NULL),
              ($1, 2, $2, 'debit', 1000, 'REF2', 'CHARGES', $4, 'bank_charge', $5, now(), 'SMS charges')`, [imp, day, randomUUID(), randomUUID(), staff]);
    const lines = async () => (await db.query("SELECT line_no, txn_date, amount_paise, reference, narration, matched_type, purged_at FROM bank_statement_lines WHERE import_id = $1 ORDER BY line_no", [imp])).rows;

    expect((await runRetention(db, yearsAfter(new Date(), 8, -2), only([], [imp]))).statementLines).toBe(0);
    expect((await runRetention(db, yearsAfter(new Date(), 8, 2), only([], [imp]))).statementLines).toBe(2);
    const after = await lines();
    expect(after.map((l) => [l.reference, l.narration, l.amount_paise, l.matched_type])).toEqual([["", "", "5000", "unmatched"], ["", "", "1000", "bank_charge"]]);
    expect(after.every((l) => l.purged_at !== null)).toBe(true);
    await expect(db.query("UPDATE bank_statement_lines SET narration = 'back' WHERE import_id = $1", [imp])).rejects.toThrow(/stays removed/);
  });

  it("outside retention the guards hold: bank details are never edited or emptied by hand", async () => {
    const r = await readyClaim(db, { amountRupees: 100, verify: false });
    await expect(db.query("UPDATE bank_account_versions SET account_number_enc = 'x' WHERE student_person_id = $1", [r.s.personId])).rejects.toThrow(/never edited/);
    await expect(db.query("UPDATE bank_account_versions SET account_number_enc = NULL, holder_name_enc = NULL WHERE student_person_id = $1", [r.s.personId])).rejects.toThrow();
  });
});
