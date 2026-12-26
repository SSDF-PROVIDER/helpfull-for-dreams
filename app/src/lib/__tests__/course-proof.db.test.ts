import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { claimBlocks } from "../claim-checks";
import { getClaim } from "../claims";
import { REFLECTION_KEYS, checkReflection, listReflections, proofOptions, reviewProof, runProofClocks, submitReflection, uploadProof } from "../course-proof";
import { destroyPersonData } from "../personal-data";
import { sourceBalances } from "../ledger";
import { confirmPayment, recordPayment } from "../payments";
import { addIstDays, istDate } from "../time";
import { jpeg } from "./files";
import { hasDb, k, testPool } from "./helpers";
import { readyClaim, resumeIfPaused, scanner, utr } from "./payments-helper";
import { makeStaff } from "./students-helper";

describe.skipIf(!hasDb)("course completion proof and overdue handling (#74)", () => {
  const db = testPool();
  beforeEach(() => resumeIfPaused(db));
  afterAll(async () => { await resumeIfPaused(db); await db.end(); });
  const status = async (id: string) => (await getClaim(db, id))!.status;
  const inbox = async (student: string, template: string) => (await db.query("SELECT 1 FROM notifications WHERE person_id = $1 AND template = $2", [student, template])).rows.length;
  const blocks = async (student: string, at: Date, o: { emergency?: boolean } = {}) => (await claimBlocks(db, student, o, at)).map((b) => b.code);

  async function pay(claimId: string, amountPaise: number) {
    const [payer, checker] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")];
    const { paymentId } = await recordPayment(db, { claimId, paidBy: payer, utr: utr(), mode: "imps", paidOn: istDate(new Date()), amountPaise, fromAccount: "Trust SB" }, {}, new Date(), { scanner }, k);
    await confirmPayment(db, { paymentId, confirmedBy: checker }, new Date(), k);
  }
  /** A course of Rs 10,000 whose first 60% is paid; its proof is due at the start of the Indian day `dueInDays` from today. */
  async function partOnePaid(dueInDays = 10) {
    const r = await readyClaim(db, { amountRupees: 10_000, kind: "course" });
    const proofDueAt = addIstDays(new Date(), dueInDays);
    await db.query("UPDATE claims SET first_part_pct = 60, proof_due_at = $2 WHERE id = $1", [r.claim.id, proofDueAt]);
    expect(r.due).toBe(600_000);
    await pay(r.claim.id, r.due);
    expect(await status(r.claim.id)).toBe("awaiting_completion_proof");
    return { ...r, proofDueAt };
  }

  it("reminders a week before and on the last day; a rejected proof is uploaded again; a verified one releases part 2, then SETTLED", async () => {
    const sponsor = await makeStaff(db, "sponsor");
    const { s, claim, proofDueAt } = await partOnePaid();
    await runProofClocks(db, addIstDays(proofDueAt, -8), k);
    expect(await inbox(s.personId, "proof.reminder")).toBe(0);
    await runProofClocks(db, addIstDays(proofDueAt, -7), k);
    await runProofClocks(db, addIstDays(proofDueAt, -6), k);
    expect(await inbox(s.personId, "proof.reminder")).toBe(1);
    await runProofClocks(db, addIstDays(proofDueAt, -1), k);
    expect(await inbox(s.personId, "proof.due_today")).toBe(1);

    await uploadProof(db, { studentPersonId: s.personId, claimId: claim.id, file: jpeg("certificate") }, {}, new Date(), { scanner }, k);
    expect(await status(claim.id)).toBe("proof_submitted");
    await expect(reviewProof(db, { claimId: claim.id, sponsorPersonId: sponsor, verified: false }, new Date(), k)).rejects.toMatchObject({ code: "invalid" });
    expect(await reviewProof(db, { claimId: claim.id, sponsorPersonId: sponsor, verified: false, note: "the certificate has no name on it" }, new Date(), k)).toEqual({ status: "awaiting_completion_proof" });
    expect(await inbox(s.personId, "proof.rejected")).toBe(1);
    await uploadProof(db, { studentPersonId: s.personId, claimId: claim.id, file: jpeg("certificate with name") }, {}, new Date(), { scanner }, k);

    // Part 2 is paid only now: the remaining 40%.
    await expect(recordPayment(db, { claimId: claim.id, paidBy: sponsor, utr: utr(), mode: "imps", paidOn: istDate(new Date()), amountPaise: 400_000, fromAccount: "Trust SB" }, {}, new Date(), { scanner }, k)).rejects.toMatchObject({ code: "not_ready" });
    expect(await reviewProof(db, { claimId: claim.id, sponsorPersonId: sponsor, verified: true }, new Date(), k)).toEqual({ status: "ready_to_pay" });
    expect((await sourceBalances(db, "claim", claim.id)).reserved).toBe(400_000);
    await pay(claim.id, 400_000);
    expect(await status(claim.id)).toBe("settled");
    const parts = await db.query("SELECT tranche_no, amount_paise FROM payments WHERE claim_id = $1 ORDER BY tranche_no", [claim.id]);
    expect(parts.rows).toEqual([{ tranche_no: 1, amount_paise: "600000" }, { tranche_no: 2, amount_paise: "400000" }]);
    await expect(db.query("UPDATE course_proof_reviews SET note = 'x' WHERE claim_id = $1", [claim.id])).rejects.toThrow(/kept as made/);
  });

  const answers = Object.fromEntries(REFLECTION_KEYS.map((key) => [key, `My answer about ${key}: I tried a small project and it did not fully work.`]));

  it("a learning reflection instead of a certificate releases part 2 the same way, and it is stored encrypted", async () => {
    const sponsor = await makeStaff(db, "sponsor");
    const { s, claim } = await partOnePaid();
    expect(await proofOptions(db, claim.id)).toEqual({ certificate: true, reflection: true });
    expect(checkReflection({ ...answers, next: "  " }).problems).toEqual(["next"]);
    await expect(submitReflection(db, { studentPersonId: s.personId, claimId: claim.id, answers: { ...answers, gap: "" } }, new Date(), k)).rejects.toMatchObject({ code: "invalid" });
    const other = await partOnePaid();
    await expect(submitReflection(db, { studentPersonId: other.s.personId, claimId: claim.id, answers }, new Date(), k)).rejects.toMatchObject({ code: "not_found" });

    await submitReflection(db, { studentPersonId: s.personId, claimId: claim.id, answers }, new Date(), k);
    expect(await status(claim.id)).toBe("proof_submitted");
    expect(await proofOptions(db, claim.id)).toEqual({ certificate: true, reflection: false }); // "both": the certificate can still be added
    await expect(submitReflection(db, { studentPersonId: s.personId, claimId: claim.id, answers }, new Date(), k)).rejects.toMatchObject({ code: "not_open" });
    const stored = (await db.query<{ answers_enc: string }>("SELECT answers_enc FROM course_reflections WHERE claim_id = $1", [claim.id])).rows[0]!.answers_enc;
    expect(stored).not.toContain("small project");
    expect((await listReflections(db, claim.id, k))[0]!.answers).toEqual(answers);
    await expect(db.query("UPDATE course_reflections SET answers_enc = 'x' WHERE claim_id = $1", [claim.id])).rejects.toThrow(/never changed/);

    expect(await reviewProof(db, { claimId: claim.id, sponsorPersonId: sponsor, verified: true, note: "honest effort" }, new Date(), k)).toEqual({ status: "ready_to_pay" });
    expect((await sourceBalances(db, "claim", claim.id)).reserved).toBe(400_000);
    expect(await proofOptions(db, claim.id)).toEqual({ certificate: false, reflection: false });
  });

  it("both: a certificate and then a reflection in the same round; never two of one kind; unreadable after erasure", async () => {
    const { s, claim } = await partOnePaid();
    await uploadProof(db, { studentPersonId: s.personId, claimId: claim.id, file: jpeg("certificate") }, {}, new Date(), { scanner }, k);
    expect(await proofOptions(db, claim.id)).toEqual({ certificate: false, reflection: true });
    await expect(uploadProof(db, { studentPersonId: s.personId, claimId: claim.id, file: jpeg("another") }, {}, new Date(), { scanner }, k)).rejects.toMatchObject({ code: "not_open" });
    await submitReflection(db, { studentPersonId: s.personId, claimId: claim.id, answers }, new Date(), k);
    expect(await status(claim.id)).toBe("proof_submitted");
    expect(await proofOptions(db, claim.id)).toEqual({ certificate: false, reflection: false });
    await destroyPersonData(db, s.personId);
    expect((await listReflections(db, claim.id, k))[0]!.answers).toBeNull();
  });

  it("past the due date new claims are blocked at once (not Emergency), the claim is PROOF OVERDUE and a late proof is refused", async () => {
    const { s, claim, proofDueAt } = await partOnePaid(3);
    expect(await blocks(s.personId, new Date(proofDueAt.getTime() - 1))).toEqual([]);
    expect(await blocks(s.personId, proofDueAt)).toEqual(["proof_overdue"]); // before any job has run
    expect(await blocks(s.personId, proofDueAt, { emergency: true })).toEqual([]);
    await runProofClocks(db, proofDueAt, k);
    expect(await status(claim.id)).toBe("proof_overdue");
    expect(await inbox(s.personId, "proof.overdue")).toBe(1);
    await expect(uploadProof(db, { studentPersonId: s.personId, claimId: claim.id, file: jpeg("late") }, {}, proofDueAt, { scanner }, k)).rejects.toMatchObject({ code: "not_open" });
  });

  it("a proof under review is not overdue; rejected after the due date it is", async () => {
    const sponsor = await makeStaff(db, "sponsor");
    const { s, claim, proofDueAt } = await partOnePaid(2);
    await uploadProof(db, { studentPersonId: s.personId, claimId: claim.id, file: jpeg("certificate") }, {}, new Date(), { scanner }, k);
    await runProofClocks(db, addIstDays(proofDueAt, 1), k);
    expect(await status(claim.id)).toBe("proof_submitted");
    expect(await blocks(s.personId, addIstDays(proofDueAt, 1))).toEqual([]);
    expect(await reviewProof(db, { claimId: claim.id, sponsorPersonId: sponsor, verified: false, note: "this is the admission letter, not completion" }, addIstDays(proofDueAt, 1), k)).toEqual({ status: "proof_overdue" });
    expect(await inbox(s.personId, "proof.rejected_late")).toBe(1);
    expect(await blocks(s.personId, addIstDays(proofDueAt, 1))).toEqual(["proof_overdue"]);
    // Only a course needs one.
    const plain = await readyClaim(db, { amountRupees: 500 });
    await expect(uploadProof(db, { studentPersonId: plain.s.personId, claimId: plain.claim.id, file: jpeg("x") }, {}, new Date(), { scanner }, k)).rejects.toMatchObject({ code: "not_course" });
  });
});
