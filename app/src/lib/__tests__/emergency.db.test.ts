import { afterAll, describe, expect, it } from "vitest";
import { attachDocument, getDraftView, missingForSubmit, saveDraft, submitDraft } from "../claim-form";
import type { DraftInput } from "../claim-form";
import { CURRENT_DECLARATION } from "../declaration";
import { EMERGENCY_KINDS } from "../domain";
import { documentsFor, rescanPending } from "../documents";
import { emergencyInfo, attachEmergencyProof, noteOverdueProofs } from "../emergency";
import { buildJobs } from "../job-registry";
import { listInbox } from "../notifications";
import { rupees } from "../money";
import { latestRouting } from "../routing";
import { approveRuleChange, currentRuleSet, proposeRuleChange, ruleSetVersion } from "../settings";
import { istDate } from "../time";
import { FakeScanner } from "../virus-scan";
import { ADVANCE_PATH, categoryWith, student, walk } from "./claim-flow-helper";
import { infectedJpeg, jpeg, pdf } from "./files";
import { hasDb, k, testPool } from "./helpers";
import { makeStaff } from "./students-helper";
import { expectTruncateRefused } from "./truncate-helper";

describe.skipIf(!hasDb)("emergency claims (#41)", () => {
  const db = testPool();
  afterAll(() => db.end());

  const emergencyCategory = () => categoryWith(db, { emergency: true, claimTypes: ["reimbursement", "advance"], minRupees: 100, typicalRupees: 1000, maxRupees: 100_000 });
  const submit = (s: string, claimId: string, at = new Date()) => submitDraft(db, { claimId, studentPersonId: s, declarationVersion: CURRENT_DECLARATION, accepted: true }, at, k);
  /** An emergency claim ready to submit: amount, purpose and kind only (no bill details, no proof). */
  async function draft(o: { studentId?: string; categoryId?: string; claimType?: "reimbursement" | "advance"; kind?: DraftInput["emergencyKind"] | null; at?: Date } = {}) {
    const studentId = o.studentId ?? (await student(db)), categoryId = o.categoryId ?? (await emergencyCategory()), at = o.at ?? new Date();
    const view = await saveDraft(db, { studentPersonId: studentId, categoryId, claimType: o.claimType ?? "reimbursement", amountPaise: rupees(5000), purpose: "Hospital admission",
      ...(o.kind === null ? {} : { emergencyKind: o.kind ?? "medical" }) }, at, k);
    return { id: view.claim.id, studentId, categoryId, at };
  }
  /** Submitted, with no proof. */
  async function submitted(o: Parameters<typeof draft>[0] = {}) { const d = await draft(o); const claim = await submit(d.studentId, d.id, d.at); return { ...d, claim }; }
  const proof = (s: string, id: string, file = jpeg("proof"), at = new Date(), scanner = new FakeScanner()) => attachEmergencyProof(db, { studentPersonId: s, claimId: id, file }, {}, at, { scanner }, k);
  /** The day `days` after a YYYY-MM-DD date, worked out here (not by the code under test). */
  const plusDays = (date: string, days: number) => new Date(Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8, 10) + days)).toISOString().slice(0, 10);
  const afterDue = async (c: { id: string }) => new Date((await emergencyInfo(db, c.id))!.proofDueAt.getTime() + 60_000);
  const proofDays = async () => (await currentRuleSet(db)).values.emergency_proof_days;

  describe("submitting", () => {
    it("needs only the kind of emergency: no bill number, seller, date or document", async () => {
      const d = await draft({ kind: null });
      expect(await missingForSubmit(db, await getDraftView(db, d.id, d.studentId))).toEqual(["what kind of emergency it is"]);
      await expect(submit(d.studentId, d.id)).rejects.toMatchObject({ code: "incomplete", message: expect.stringContaining("what kind of emergency") });
      await saveDraft(db, { studentPersonId: d.studentId, claimId: d.id, emergencyKind: "accident" }, new Date(), k);
      expect(await missingForSubmit(db, await getDraftView(db, d.id, d.studentId))).toEqual([]);
      expect((await submit(d.studentId, d.id)).status).toBe("awaiting_approver");
    });
    it("an advance in an emergency category needs only the kind too", async () => {
      const d = await draft({ claimType: "advance" });
      expect(await missingForSubmit(db, await getDraftView(db, d.id, d.studentId))).toEqual([]);
    });
    it("all four kinds are accepted, and the choice is kept and frozen after submitting", async () => {
      for (const kind of EMERGENCY_KINDS) {
        const c = await submitted({ kind });
        expect((await getDraftView(db, c.id, c.studentId)).details.emergencyKind).toBe(kind);
        expect((await emergencyInfo(db, c.id))!.kind).toBe(kind);
        await expect(db.query("UPDATE claim_details SET emergency_kind = 'disaster' WHERE claim_id = $1", [c.id])).rejects.toThrow(/record and cannot change/);
      }
    });
    it("a kind that is not on the list is refused", async () => {
      const d = await draft();
      await expect(saveDraft(db, { studentPersonId: d.studentId, claimId: d.id, emergencyKind: "boredom" as never }, new Date(), k)).rejects.toMatchObject({ code: "incomplete", message: expect.stringContaining("emergency kind") });
    });
    it("an ordinary category is unchanged: it still needs its bill details and the bill", async () => {
      const cat = await categoryWith(db, { claimTypes: ["reimbursement", "advance"] }), s = await student(db);
      const view = await saveDraft(db, { studentPersonId: s, categoryId: cat, claimType: "reimbursement", amountPaise: rupees(500), purpose: "Books" }, new Date(), k);
      expect(await missingForSubmit(db, await getDraftView(db, view.claim.id, s))).toEqual(["the bill number", "who sold it (the seller)", "the date on the bill", "a photo or PDF of the bill"]);
    });
    it("is never blocked by bills: a student with an overdue advance bill can still make an emergency claim, but not an ordinary one", async () => {
      const s = await student(db), ordinary = await categoryWith(db, { claimTypes: ["reimbursement", "advance"] }), emergency = await emergencyCategory();
      const adv = await saveDraft(db, { studentPersonId: s, categoryId: ordinary, claimType: "advance", amountPaise: rupees(900), purpose: "Hostel" }, new Date(), k);
      await submit(s, adv.claim.id);
      await walk(db, adv.claim.id, s, ...ADVANCE_PATH.bill_overdue!);
      await expect(saveDraft(db, { studentPersonId: s, categoryId: ordinary, claimType: "reimbursement", amountPaise: rupees(100), purpose: "x" }, new Date(), k)).rejects.toMatchObject({ code: "not_eligible" });
      const d = await draft({ studentId: s, categoryId: emergency });
      expect((await submit(s, d.id)).status).toBe("awaiting_approver");
    });
    it("is never approved automatically, however small, and goes to an approver", async () => {
      const c = await submitted({ claimType: "advance", categoryId: await emergencyCategory() });
      await db.query("SELECT 1"); // (the amount is ₹5,000: above Min anyway; the next claim is tiny)
      const s = await student(db), cat = await emergencyCategory();
      const tiny = await saveDraft(db, { studentPersonId: s, categoryId: cat, claimType: "advance", amountPaise: rupees(100), purpose: "Ambulance", emergencyKind: "medical" }, new Date(), k);
      expect((await submit(s, tiny.claim.id)).status).toBe("awaiting_approver");
      expect(await latestRouting(db, tiny.claim.id)).toMatchObject({ route: "approver", reasons: ["emergency"] });
      expect(c.claim.status).toBe("awaiting_approver");
    });
  });

  describe("the time to send proof", () => {
    it("starts when the claim is submitted, from the rules it was submitted under, and runs to the end of that last day in India", async () => {
      const c = await submitted();
      const days = (await ruleSetVersion(db, c.claim.ruleVersion))!.values.emergency_proof_days;
      const info = (await emergencyInfo(db, c.id, c.at))!;
      expect(info).toMatchObject({ proofReceivedAt: null, overdueNotedAt: null, awaitingProof: true });
      expect(info.proofDueAt).toEqual(new Date(`${plusDays(istDate(c.at), days + 1)}T00:00:00+05:30`)); // midnight after the last day
    });
    it("the default is 7 days (the plan's number)", async () => {
      const { DEFAULTS } = await import("../settings");
      expect(DEFAULTS.emergency_proof_days).toBe(7);
    });
    it("the student is told by when to send it, in the app and by email", async () => {
      const c = await submitted();
      const inbox = await listInbox(db, c.studentId);
      expect(inbox.find((m) => m.title === "Send your proof")!.body).toContain(c.claim.ref);
      const email = await db.query("SELECT 1 FROM notification_deliveries d JOIN notifications n ON n.id = d.notification_id WHERE n.person_id = $1 AND n.template = 'emergency.proof_due' AND d.channel = 'email'", [c.studentId]);
      expect(email.rows).toHaveLength(1);
    });
    it("proof attached with the claim counts as received at once, and the student is not asked for it", async () => {
      const d = await draft();
      await attachDocument(db, { studentPersonId: d.studentId, claimId: d.id, file: jpeg("with the claim"), kind: "claim_proof" }, {}, new Date(), { scanner: new FakeScanner() }, k);
      const claim = await submit(d.studentId, d.id);
      expect((await emergencyInfo(db, claim.id))!.proofReceivedAt).not.toBeNull();
      expect((await listInbox(db, d.studentId)).some((m) => m.title === "Send your proof")).toBe(false);
    });
    it("the time follows the setting: shortened, a new claim has less time, and the earlier claim keeps what it had", async () => {
      const [a, b] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")];
      const before = await proofDays();
      const change = async (n: number) => approveRuleChange(db, { id: await proposeRuleChange(db, { proposedBy: a, changes: { emergency_proof_days: n }, reason: "test" }, new Date(), k), approvedBy: b }, new Date(), k);
      try {
        const early = await submitted();
        await change(before === 3 ? 4 : 3);
        const later = await submitted();
        const gap = (c: typeof early) => emergencyInfo(db, c.id, c.at).then((i) => Math.round((i!.proofDueAt.getTime() - new Date(`${istDate(c.at)}T00:00:00+05:30`).getTime()) / 86_400_000) - 1);
        expect(await gap(early)).toBe(before);
        expect(await gap(later)).toBe(before === 3 ? 4 : 3);
      } finally { await change(before); }
    });
  });

  describe("sending proof after submitting", () => {
    it("is allowed while the time lasts: it is stored as a document of the claim and records when proof arrived", async () => {
      const c = await submitted();
      const at = new Date(c.at.getTime() + 3600_000);
      const up = await proof(c.studentId, c.id, jpeg("later"), at);
      expect(up).toMatchObject({ version: 1, scanStatus: "clean" });
      expect((await documentsFor(db, "claim", c.id)).map((d) => d.kind)).toEqual(["claim_proof"]);
      const info = (await emergencyInfo(db, c.id, at))!;
      expect(info.proofReceivedAt).toEqual(at);
      expect(info).toMatchObject({ hasProof: true, windowOpen: true, awaitingProof: false }); // proof is in, and more can still be sent
    });
    it("more pages can follow, and the first arrival time is not overwritten", async () => {
      const c = await submitted();
      const first = new Date(c.at.getTime() + 1000), second = new Date(c.at.getTime() + 86_400_000);
      await proof(c.studentId, c.id, jpeg("page 1"), first);
      await proof(c.studentId, c.id, jpeg("page 2"), second);
      expect((await documentsFor(db, "claim", c.id))).toHaveLength(2);
      expect((await emergencyInfo(db, c.id, second))!.proofReceivedAt).toEqual(first);
    });
    it("works up to the last moment of the last day, and not after", async () => {
      const c = await submitted();
      const due = (await emergencyInfo(db, c.id))!.proofDueAt;
      await expect(proof(c.studentId, c.id, jpeg("last second"), new Date(due.getTime() - 1))).resolves.toMatchObject({ version: 1 });
      const late = await submitted();
      const lateDue = (await emergencyInfo(db, late.id))!.proofDueAt;
      await expect(proof(late.studentId, late.id, jpeg("too late"), lateDue)).rejects.toMatchObject({ code: "window_closed", status: 409 });
      expect((await emergencyInfo(db, late.id))!.proofReceivedAt).toBeNull();
      expect(await documentsFor(db, "claim", late.id)).toEqual([]);
    });
    it("is refused for another student's claim (as if it did not exist), for a claim that is not an emergency, and for a draft", async () => {
      const c = await submitted(), stranger = await student(db);
      await expect(proof(stranger, c.id)).rejects.toMatchObject({ code: "not_found", status: 404 });
      const ordinary = await categoryWith(db, { claimTypes: ["reimbursement", "advance"] }), s = await student(db);
      const adv = await saveDraft(db, { studentPersonId: s, categoryId: ordinary, claimType: "advance", amountPaise: rupees(900), purpose: "Hostel" }, new Date(), k);
      await expect(proof(s, adv.claim.id)).rejects.toMatchObject({ code: "not_emergency" }); // a draft
      await submit(s, adv.claim.id);
      await expect(proof(s, adv.claim.id)).rejects.toMatchObject({ code: "not_emergency" }); // submitted, but not an emergency
      const d = await draft();
      await expect(proof(d.studentId, d.id)).rejects.toMatchObject({ code: "not_emergency" });
    });
    it("is refused once the claim is cancelled or rejected: there is nothing left to prove", async () => {
      const cancelled = await submitted();
      await walk(db, cancelled.id, cancelled.studentId, "cancelled");
      await expect(proof(cancelled.studentId, cancelled.id)).rejects.toMatchObject({ code: "claim_closed" });
      const rejected = await submitted();
      await walk(db, rejected.id, rejected.studentId, "rejected");
      await expect(proof(rejected.studentId, rejected.id)).rejects.toMatchObject({ code: "claim_closed" });
    });
    it("an infected file is refused and does not count as proof; a file waiting in quarantine does", async () => {
      const c = await submitted();
      await expect(proof(c.studentId, c.id, infectedJpeg())).rejects.toMatchObject({ code: "infected" });
      expect((await emergencyInfo(db, c.id))!.proofReceivedAt).toBeNull();
      const down = new FakeScanner(); down.down = true;
      expect(await proof(c.studentId, c.id, pdf("while down"), new Date(), down)).toMatchObject({ scanStatus: "pending" });
      expect((await emergencyInfo(db, c.id))!.proofReceivedAt).not.toBeNull();
    });
    it("a proof the virus check blocks later does not count: the student is asked again while the time lasts, and it is noted after", async () => {
      const c = await submitted();
      const down = new FakeScanner(); down.down = true;
      await proof(c.studentId, c.id, infectedJpeg(), c.at, down); // waits in quarantine while the scanner is down
      expect(await emergencyInfo(db, c.id, c.at)).toMatchObject({ hasProof: true, awaitingProof: false });
      await rescanPending(db, { scanner: new FakeScanner() }, new Date(), k, 500); // now it is found infected
      expect(await emergencyInfo(db, c.id, c.at)).toMatchObject({ hasProof: false, windowOpen: true, awaitingProof: true });
      const after = await afterDue(c);
      expect((await noteOverdueProofs(db, after, k)).noted).toBeGreaterThanOrEqual(1);
      expect((await emergencyInfo(db, c.id, after))!).toMatchObject({ overdueNotedAt: after, hasProof: false, windowOpen: false });
    });
    it("a second proof, clean, after the first was blocked, counts", async () => {
      const c = await submitted();
      const down = new FakeScanner(); down.down = true;
      await proof(c.studentId, c.id, infectedJpeg(), c.at, down);
      await rescanPending(db, { scanner: new FakeScanner() }, new Date(), k, 500);
      await proof(c.studentId, c.id, jpeg("a clean copy"), c.at);
      expect(await emergencyInfo(db, c.id, c.at)).toMatchObject({ hasProof: true });
      expect((await db.query("SELECT 1 FROM claim_events WHERE claim_id = $1 AND kind = 'emergency_proof_overdue'", [c.id])).rows).toHaveLength(0);
      await noteOverdueProofs(db, await afterDue(c), k);
      expect((await emergencyInfo(db, c.id))!.overdueNotedAt).toBeNull();
    });
    it("a wrong type of file is refused and changes nothing", async () => {
      const c = await submitted();
      await expect(proof(c.studentId, c.id, Buffer.from("MZ program"))).rejects.toMatchObject({ code: "bad_type" });
      expect((await emergencyInfo(db, c.id))!.proofReceivedAt).toBeNull();
    });
  });

  describe("when no proof arrives", () => {
    it("is noted once when the time has passed: a note on the claim, the audit log, and a message to the sponsors", async () => {
      const sponsor = await makeStaff(db, "sponsor");
      const c = await submitted();
      const before = await noteOverdueProofs(db, new Date(c.at.getTime() + 3600_000), k);
      expect((await emergencyInfo(db, c.id))!.overdueNotedAt).toBeNull(); // not yet
      expect(before.failed).toBe(0);
      const at = await afterDue(c);
      expect((await noteOverdueProofs(db, at, k)).noted).toBeGreaterThanOrEqual(1);
      expect((await emergencyInfo(db, c.id))!.overdueNotedAt).toEqual(at);
      expect(await noteOverdueProofs(db, at, k)).toEqual({ noted: 0, failed: 0 }); // and only once
      expect((await db.query("SELECT 1 FROM claim_events WHERE claim_id = $1 AND kind = 'emergency_proof_overdue'", [c.id])).rows).toHaveLength(1);
      expect((await db.query("SELECT 1 FROM audit_events WHERE entity_id = $1 AND action = 'claim.emergency_proof_overdue'", [c.id])).rows).toHaveLength(1);
      expect((await listInbox(db, sponsor)).some((m) => m.title === "Emergency proof not received" && m.body.includes(c.claim.ref))).toBe(true);
    });
    it("is left alone when proof did arrive, or the claim was cancelled or rejected", async () => {
      const withProof = await submitted(), cancelled = await submitted(), rejected = await submitted();
      await proof(withProof.studentId, withProof.id);
      await walk(db, cancelled.id, cancelled.studentId, "cancelled");
      await walk(db, rejected.id, rejected.studentId, "rejected");
      const at = new Date(Date.now() + 40 * 86_400_000);
      await noteOverdueProofs(db, at, k);
      for (const c of [withProof, cancelled, rejected]) expect((await emergencyInfo(db, c.id))!.overdueNotedAt).toBeNull();
    });
    it("two runs at the same moment note it once", async () => {
      const c = await submitted();
      const at = await afterDue(c);
      await Promise.all([noteOverdueProofs(db, at, k), noteOverdueProofs(db, at, k)]);
      expect((await db.query("SELECT 1 FROM claim_events WHERE claim_id = $1 AND kind = 'emergency_proof_overdue'", [c.id])).rows).toHaveLength(1);
    });
    it("the student's own timeline does not carry it", async () => {
      const c = await submitted();
      await noteOverdueProofs(db, await afterDue(c), k);
      const { claimTimeline } = await import("../claims");
      expect(JSON.stringify(await claimTimeline(db, c.id, { kind: "student", personId: c.studentId }))).not.toMatch(/proof/i);
    });
    it("runs as a scheduled job", async () => {
      const job = buildJobs().find((j) => j.name === "emergency-proof-overdue")!;
      expect(job).toBeTruthy();
      expect(await job.run({ pool: db, now: new Date() } as Parameters<typeof job.run>[0])).toEqual({ noted: expect.any(Number), failed: 0 });
    });
    it("a claim whose note fails is counted as failed, left unnoted, and noted on the next run", async () => {
      const c = await submitted();
      const at = await afterDue(c);
      // A pool whose transactions refuse to note this one claim, as a database error would.
      const failing = {
        query: db.query.bind(db),
        connect: async () => {
          const client = await db.connect();
          return new Proxy(client, { get: (target, prop, recv) => prop !== "query" ? Reflect.get(target, prop, recv) : (sql: unknown, params?: unknown[]) =>
            typeof sql === "string" && sql.startsWith("UPDATE emergency_claims SET overdue_noted_at") && params?.[0] === c.id
              ? Promise.reject(new Error("simulated database error")) : target.query(sql as string, params) });
        },
      } as unknown as typeof db;
      expect((await noteOverdueProofs(failing, at, k)).failed).toBeGreaterThanOrEqual(1);
      expect((await emergencyInfo(db, c.id))!.overdueNotedAt).toBeNull(); // rolled back: no note, no event
      expect((await db.query("SELECT 1 FROM claim_events WHERE claim_id = $1 AND kind = 'emergency_proof_overdue'", [c.id])).rows).toHaveLength(0);
      expect(await noteOverdueProofs(db, at, k)).toMatchObject({ failed: 0 });
      expect((await emergencyInfo(db, c.id))!.overdueNotedAt).toEqual(at);
    });
  });

  describe("the record", () => {
    it("the due time never changes, the two times are set once and never undone, nothing is deleted or emptied", async () => {
      const c = await submitted();
      await expect(db.query("UPDATE emergency_claims SET proof_due_at = proof_due_at + interval '1 day' WHERE claim_id = $1", [c.id])).rejects.toThrow(/cannot be changed/);
      await proof(c.studentId, c.id);
      await expect(db.query("UPDATE emergency_claims SET proof_received_at = NULL WHERE claim_id = $1", [c.id])).rejects.toThrow(/cannot be changed/);
      await expect(db.query("UPDATE emergency_claims SET proof_received_at = now() + interval '1 day' WHERE claim_id = $1", [c.id])).rejects.toThrow(/cannot be changed/);
      await expect(db.query("DELETE FROM emergency_claims WHERE claim_id = $1", [c.id])).rejects.toThrow(/never deleted/);
      await expectTruncateRefused(db, "emergency_claims");
    });
    it("proof that arrives just as the job notes the claim is accepted without an error (the upload's time was taken before it waited)", async () => {
      const c = await submitted();
      await noteOverdueProofs(db, await afterDue(c), k);
      const staleNow = new Date((await emergencyInfo(db, c.id))!.proofDueAt.getTime() - 1000);
      await expect(proof(c.studentId, c.id, jpeg("just in time"), staleNow)).resolves.toMatchObject({ version: 1 });
      expect(await emergencyInfo(db, c.id, staleNow)).toMatchObject({ hasProof: true, overdueNotedAt: expect.any(Date) });
    });
    it("only emergency claims have a record", async () => {
      const ordinary = await categoryWith(db, { claimTypes: ["reimbursement", "advance"] }), s = await student(db);
      const adv = await saveDraft(db, { studentPersonId: s, categoryId: ordinary, claimType: "advance", amountPaise: rupees(900), purpose: "Hostel" }, new Date(), k);
      await submit(s, adv.claim.id);
      expect(await emergencyInfo(db, adv.claim.id)).toBeNull();
    });
  });
});
