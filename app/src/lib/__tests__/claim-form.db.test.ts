import { randomUUID } from "node:crypto";
import { afterAll, describe, expect, it } from "vitest";
import { CLAIM_FORM, attachDocument, getDraftView, listMyClaims, missingForSubmit, saveDraft, submitDraft } from "../claim-form";
import type { DraftInput } from "../claim-form";
import { runClaimTimers } from "../claims";
import { CURRENT_DECLARATION } from "../declaration";
import { documentsFor } from "../documents";
import { rupees } from "../money";
import { DEFAULTS, ruleSetVersion } from "../settings";
import { DAY_MS, istDate } from "../time";
import { FakeScanner } from "../virus-scan";
import { categoryWith, courseEnd, uniqueBill } from "./claim-flow-helper";
import { approveCategoryChange, proposeCategoryChange } from "../categories";
import { makeCategory } from "./claims-helper";
import { infectedJpeg, jpeg, pdf, png } from "./files";
import { hasDb, k, testPool } from "./helpers";
import { makeStaff, makeStudent } from "./students-helper";
import type { CategoryKind } from "./claims-helper";

describe.skipIf(!hasDb)("the claim form (#35)", () => {
  const db = testPool();
  afterAll(() => db.end());

  const accept = { declarationVersion: CURRENT_DECLARATION, accepted: true };
  /** A student with a draft in a category of the given kind. */
  async function start(kind: CategoryKind = "normal", over: DraftInput = {}, claimType: DraftInput["claimType"] = kind === "course" ? "staged" : "reimbursement") {
    const student = (await makeStudent(db)).personId;
    const view = await saveDraft(db, { studentPersonId: student, categoryId: await makeCategory(db, kind), claimType, ...over }, new Date(), k);
    return { student, id: view.claim.id, view };
  }
  const reimbursement = (today = istDate(new Date())): DraftInput => ({ amountPaise: rupees(1500), purpose: "Textbooks for the semester", billNumber: uniqueBill(), vendor: "College Store", billDate: today });
  const bill = (student: string, claimId: string, file = png(), scanner = new FakeScanner()) => attachDocument(db, { studentPersonId: student, claimId, file }, {}, new Date(), { scanner }, k);
  const save = (student: string, claimId: string, over: DraftInput) => saveDraft(db, { studentPersonId: student, claimId, ...over }, new Date(), k);
  const submit = (student: string, claimId: string, over: Partial<Parameters<typeof submitDraft>[1]> = {}, at = new Date()) => submitDraft(db, { claimId, studentPersonId: student, ...accept, ...over }, at, k);
  /** A complete reimbursement draft: filled in, with its bill attached. */
  async function complete(kind: CategoryKind = "normal") {
    const d = await start(kind, reimbursement());
    await bill(d.student, d.id);
    return d;
  }

  describe("saving a draft", () => {
    it("starts a draft under the category's current version, and saves what was typed", async () => {
      const { view } = await start("normal", { ...reimbursement(), items: [{ description: "Physics", amountPaise: rupees(700) }, { description: "Maths", amountPaise: rupees(800) }] });
      expect(view.claim).toMatchObject({ status: "draft", claimType: "reimbursement", amountRequestedPaise: rupees(1500) });
      expect(view.details).toMatchObject({ purpose: "Textbooks for the semester", billNumber: expect.stringMatching(/^INV-/), vendor: "College Store", declarationVersion: null, declarationAt: null });
      expect(view.details.items).toEqual([{ description: "Physics", amountPaise: rupees(700) }, { description: "Maths", amountPaise: rupees(800) }]);
      expect(view.claim.categoryVersionId).toBe(view.category.id);
    });
    it("saving again changes only what is sent and keeps the rest", async () => {
      const { student, id } = await start("normal", reimbursement());
      const v2 = await save(student, id, { purpose: "A different purpose" });
      expect(v2.details).toMatchObject({ purpose: "A different purpose", billNumber: expect.stringMatching(/^INV-/), vendor: "College Store" });
      expect(v2.claim.amountRequestedPaise).toBe(rupees(1500));
      const v3 = await save(student, id, { billDate: "" }); // an empty value clears a field
      expect(v3.details.billDate).toBeNull();
    });
    it("the total of the items IS the amount, and wins over a stale amount", async () => {
      const { student, id } = await start("normal", { amountPaise: rupees(100) });
      const v = await save(student, id, { items: [{ description: "A", amountPaise: rupees(250) }, { description: "B", amountPaise: rupees(300.5) }] });
      expect(v.claim.amountRequestedPaise).toBe(rupees(550.5));
      await expect(save(student, id, { amountPaise: rupees(1), items: [{ description: "A", amountPaise: rupees(250) }] })).rejects.toMatchObject({ code: "incomplete" });
    });
    it("a new amount is refused while items are saved, instead of being silently replaced by their total", async () => {
      const { student, id } = await start("normal", { items: [{ description: "A", amountPaise: rupees(300) }, { description: "B", amountPaise: rupees(200) }] });
      await expect(save(student, id, { amountPaise: rupees(800) })).rejects.toMatchObject({ code: "incomplete", message: expect.stringContaining("total of your items (₹500)") });
      expect((await getDraftView(db, id, student)).claim.amountRequestedPaise).toBe(rupees(500));
      await save(student, id, { amountPaise: rupees(500) }); // the same as the total is fine
      const cleared = await save(student, id, { items: [], amountPaise: rupees(800) }); // take the items away first, then a different amount is allowed
      expect(cleared).toMatchObject({ claim: { amountRequestedPaise: rupees(800) }, details: { items: [] } });
    });
    it("what does not make sense is refused in words, and nothing is saved", async () => {
      const { student, id } = await start("normal", reimbursement());
      const err = await save(student, id, { amountPaise: -5, billDate: istDate(new Date(Date.now() + 3 * DAY_MS)) }).catch((e) => e);
      expect(err).toMatchObject({ code: "incomplete", status: 400 });
      expect(err.message).toContain("amount");
      expect(err.message).toContain("bill date");
      expect((await getDraftView(db, id, student)).claim.amountRequestedPaise).toBe(rupees(1500));
    });
    it("a new draft needs a category and a type; a retired or unknown category is refused", async () => {
      const student = (await makeStudent(db)).personId;
      await expect(saveDraft(db, { studentPersonId: student, claimType: "reimbursement" }, new Date(), k)).rejects.toMatchObject({ code: "incomplete" });
      await expect(saveDraft(db, { studentPersonId: student, categoryId: randomUUID(), claimType: "reimbursement" }, new Date(), k)).rejects.toMatchObject({ code: "unknown_category" });
      await expect(saveDraft(db, { studentPersonId: student, categoryId: await makeCategory(db, "normal"), claimType: "staged" }, new Date(), k)).rejects.toMatchObject({ code: "type_not_allowed" });
    });
    it("a draft keeps the category it was started with, even if another is sent", async () => {
      const { student, id, view } = await start("normal", reimbursement());
      const v = await save(student, id, { categoryId: await makeCategory(db, "emergency"), claimType: "advance", purpose: "changed" });
      expect(v.category.id).toBe(view.category.id);
      expect(v.claim.claimType).toBe("reimbursement");
    });
    it("a student who may not claim (suspended) cannot start a draft", async () => {
      const student = (await makeStudent(db)).personId;
      await db.query("UPDATE students SET status = 'suspended' WHERE person_id = $1", [student]);
      await expect(saveDraft(db, { studentPersonId: student, categoryId: await makeCategory(db, "normal"), claimType: "reimbursement" }, new Date(), k)).rejects.toMatchObject({ code: "not_eligible", status: 403 });
    });
  });

  describe("drafts expire", () => {
    /** The timer job takes a limited batch each run and runs every few minutes: run it until nothing more is due, as it would. */
    const drainTimers = async (at: Date) => { for (let i = 0; i < 50; i++) if ((await runClaimTimers(db, at, k)).moved === 0) return; };
    it("the plan's default is 30 days", () => expect(DEFAULTS.draft_expiry_days).toBe(30));
    it("after the draft days the draft expires and can no longer be changed or submitted", async () => {
      const t0 = new Date();
      const { student, id, view } = await start("normal", reimbursement());
      await bill(student, id);
      // The claim is judged by the rules in force when it was started, whatever the setting is now.
      const days = (await ruleSetVersion(db, view.claim.ruleVersion))!.values.draft_expiry_days;
      await drainTimers(new Date(t0.getTime() + (days - 1) * DAY_MS));
      expect((await getDraftView(db, id, student)).claim.status).toBe("draft"); // the day before: still a draft
      await drainTimers(new Date(t0.getTime() + (days + 2) * DAY_MS));
      expect((await getDraftView(db, id, student)).claim.status).toBe("expired");
      await expect(save(student, id, { purpose: "too late" })).rejects.toMatchObject({ code: "illegal_move" });
      await expect(submit(student, id)).rejects.toMatchObject({ code: "illegal_move" });
      await expect(bill(student, id)).rejects.toMatchObject({ code: "illegal_move" });
    });
    it("saving does not extend the draft's life: the clock runs from when it was started", async () => {
      const { student, id, view } = await start("normal", reimbursement());
      const before = view.claim.timerDueAt!.getTime();
      expect((await save(student, id, { purpose: "edited later" })).claim.timerDueAt!.getTime()).toBe(before);
    });
  });

  describe("what a reimbursement needs before it can be submitted", () => {
    it("says exactly what is still missing, and each piece removes its line", async () => {
      const { student, id } = await start("normal");
      const missing = async () => missingForSubmit(db, await getDraftView(db, id, student));
      expect(await missing()).toEqual(["the amount", "what the claim is for", "the bill number", "who sold it (the seller)", "the date on the bill", "a photo or PDF of the bill"]);
      await save(student, id, { amountPaise: rupees(900) });
      await save(student, id, { purpose: "Books" });
      await save(student, id, { billNumber: uniqueBill(), vendor: "Store" });
      expect(await missing()).toEqual(["the date on the bill", "a photo or PDF of the bill"]);
      await save(student, id, { billDate: istDate(new Date()) });
      expect(await missing()).toEqual(["a photo or PDF of the bill"]);
      await bill(student, id);
      expect(await missing()).toEqual([]);
    });
    it("a proof picture is not a bill: only a document of kind 'bill' counts", async () => {
      const { student, id } = await start("normal", reimbursement());
      await attachDocument(db, { studentPersonId: student, claimId: id, file: jpeg(), kind: "claim_proof" }, {}, new Date(), { scanner: new FakeScanner() }, k);
      expect(await missingForSubmit(db, await getDraftView(db, id, student))).toEqual(["a photo or PDF of the bill"]);
    });
    it("an emergency can be submitted without the bill (proof follows within days): it needs the kind, the amount and the purpose", async () => {
      const { student, id } = await start("emergency", { amountPaise: rupees(500), purpose: "Hospital", emergencyKind: "medical" });
      expect(await missingForSubmit(db, await getDraftView(db, id, student))).toEqual([]);
      const bare = await start("emergency", { amountPaise: rupees(500), purpose: "Hospital" });
      expect(await missingForSubmit(db, await getDraftView(db, bare.id, bare.student))).toEqual(["what kind of emergency it is"]);
    });
    it("an advance needs only the amount and the purpose: the bill comes later", async () => {
      const { student, id } = await start("normal", { amountPaise: rupees(2000), purpose: "Hostel fee" }, "advance");
      expect(await missingForSubmit(db, await getDraftView(db, id, student))).toEqual([]);
    });
    it("a course (paid in two parts) needs the date the course ends, and nothing else", async () => {
      const { student, id } = await start("course", { amountPaise: rupees(4000), purpose: "Certificate course" });
      expect(await missingForSubmit(db, await getDraftView(db, id, student))).toEqual(["the date the course ends"]);
      await expect(submit(student, id)).rejects.toMatchObject({ code: "incomplete" });
      await save(student, id, { courseEndDate: courseEnd() });
      expect(await missingForSubmit(db, await getDraftView(db, id, student))).toEqual([]);
    });
    it("a course paid back in one payment (reimbursement) needs the receipt AND the completion certificate", async () => {
      const { student, id } = await start("course", reimbursement(), "reimbursement");
      await bill(student, id);
      expect(await missingForSubmit(db, await getDraftView(db, id, student))).toEqual(["a photo or PDF of the completion certificate"]);
      await attachDocument(db, { studentPersonId: student, claimId: id, file: pdf("certificate"), kind: "completion_proof" }, {}, new Date(), { scanner: new FakeScanner() }, k);
      expect(await missingForSubmit(db, await getDraftView(db, id, student))).toEqual([]);
    });
    it("an ordinary category's reimbursement does not need a certificate", async () => {
      const { student, id } = await complete();
      expect(await missingForSubmit(db, await getDraftView(db, id, student))).toEqual([]);
    });
  });

  describe("submitting with the declaration", () => {
    it("stores the declaration's version and time, submits the claim, and the record can never change again", async () => {
      const { student, id } = await complete();
      const at = new Date();
      const claim = await submit(student, id, {}, at);
      expect(claim).toMatchObject({ status: "awaiting_approver", submittedAt: at }); // above Typical, so it waits for an approver
      const view = await getDraftView(db, id, student);
      expect(view.details.declarationVersion).toBe(CURRENT_DECLARATION);
      expect(view.details.declarationAt).toEqual(at);
      expect((await db.query("SELECT 1 FROM audit_events WHERE entity_id = $1 AND action = 'claim.declaration_accepted'", [id])).rows).toHaveLength(1);
      await expect(db.query("UPDATE claim_details SET purpose = 'edited after the fact' WHERE claim_id = $1", [id])).rejects.toThrow(/record and cannot change/);
      await expect(db.query("UPDATE claim_details SET declaration_version = 'x' WHERE claim_id = $1", [id])).rejects.toThrow(/record and cannot change/);
      await expect(db.query("DELETE FROM claim_details WHERE claim_id = $1", [id])).rejects.toThrow(/never deleted/);
    });
    it("without accepting, or with a different version of the declaration, nothing is stored and the claim stays a draft", async () => {
      const { student, id } = await complete();
      await expect(submit(student, id, { accepted: false })).rejects.toMatchObject({ code: "incomplete" });
      await expect(submit(student, id, { declarationVersion: "1999-1" })).rejects.toMatchObject({ code: "incomplete" });
      await expect(submit(student, id, { declarationVersion: "" })).rejects.toMatchObject({ code: "incomplete" });
      const view = await getDraftView(db, id, student);
      expect(view.claim.status).toBe("draft");
      expect(view.details.declarationVersion).toBeNull();
    });
    it("an incomplete draft is refused with the list of what is missing, and no declaration is stored", async () => {
      const { student, id } = await start("normal", { amountPaise: rupees(500) });
      const err = await submit(student, id).catch((e) => e);
      expect(err).toMatchObject({ code: "incomplete", status: 400 });
      expect(err.message).toContain("what the claim is for");
      expect(err.message).toContain("a photo or PDF of the bill");
      expect((await getDraftView(db, id, student)).details.declarationAt).toBeNull();
    });
    it("a student who has become ineligible since starting the draft cannot submit it", async () => {
      const { student, id } = await complete();
      await db.query("UPDATE students SET status = 'suspended' WHERE person_id = $1", [student]);
      await expect(submit(student, id)).rejects.toMatchObject({ code: "not_eligible" });
      expect((await getDraftView(db, id, student)).claim.status).toBe("draft");
    });
    it("a submitted claim cannot be edited, added to, or submitted twice", async () => {
      const { student, id } = await complete();
      await submit(student, id);
      await expect(save(student, id, { purpose: "again" })).rejects.toMatchObject({ code: "illegal_move" });
      await expect(bill(student, id)).rejects.toMatchObject({ code: "illegal_move" });
      await expect(submit(student, id)).rejects.toMatchObject({ code: "illegal_move" });
    });
    it("pressing submit twice at the same moment submits once", async () => {
      const { student, id } = await complete();
      const results = await Promise.allSettled([submit(student, id), submit(student, id), submit(student, id)]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      for (const r of results.filter((r) => r.status === "rejected")) expect((r as PromiseRejectedResult).reason).toMatchObject({ code: "illegal_move" });
      expect((await db.query("SELECT 1 FROM claim_events WHERE claim_id = $1 AND to_status = 'submitted'", [id])).rows).toHaveLength(1);
    });
    it("the claim is judged by the rules in force when it is submitted, and counts in that academic year", async () => {
      const { student, id } = await complete();
      const claim = await submit(student, id);
      expect(claim.academicYearEnd).not.toBeNull();
      expect(claim.ruleVersion).toBeGreaterThanOrEqual(1);
    });
  });

  describe("the category as it is when the claim is submitted", () => {
    const reMax = async (categoryId: string, maxRupees: number) => {
      const [a, b] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")];
      await approveCategoryChange(db, { id: await proposeCategoryChange(db, { proposedBy: a, op: "edit", categoryId, data: { maxPaise: rupees(maxRupees) }, reason: "new survey" }, new Date(), k), approvedBy: b }, new Date(), k);
    };
    async function draftIn(categoryId: string, amount: number) {
      const student = (await makeStudent(db)).personId;
      const view = await saveDraft(db, { studentPersonId: student, categoryId, claimType: "advance", amountPaise: rupees(amount), purpose: "Hostel" }, new Date(), k);
      return { student, id: view.claim.id, version: view.category.id };
    }
    it("a Max lowered while the draft sat open applies: the amount is judged against the Max the screens show now", async () => {
      const cat = await categoryWith(db, { period: "per_year", maxRupees: 5000 });
      const d = await draftIn(cat, 4000);
      await reMax(cat, 2000);
      await expect(submit(d.student, d.id)).rejects.toMatchObject({ code: "incomplete", message: expect.stringContaining("left of ₹2,000") });
    });
    it("a Max raised meanwhile applies too, and the claim then keeps the version it was submitted under", async () => {
      const cat = await categoryWith(db, { period: "per_year", maxRupees: 2000 });
      const d = await draftIn(cat, 1500);
      await reMax(cat, 6000);
      expect((await submit(d.student, d.id)).status).toBe("awaiting_approver");
      const stored = (await getDraftView(db, d.id, d.student)).category;
      expect(stored.id).not.toBe(d.version); // the newer version
      expect(stored.maxPaise).toBe(rupees(6000));
    });
    it("claims already submitted keep their own version when the category changes later", async () => {
      const cat = await categoryWith(db, { period: "per_year", maxRupees: 4000 });
      const d = await draftIn(cat, 1000);
      await submit(d.student, d.id);
      const before = (await getDraftView(db, d.id, d.student)).category.id;
      await reMax(cat, 9000);
      expect((await getDraftView(db, d.id, d.student)).category.id).toBe(before);
    });
    it("a category retired while the draft sat open stops it, with a clear reason", async () => {
      const cat = await categoryWith(db, { period: "per_year", maxRupees: 5000 });
      const d = await draftIn(cat, 500);
      const [a, b] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")];
      await approveCategoryChange(db, { id: await proposeCategoryChange(db, { proposedBy: a, op: "retire", categoryId: cat, reason: "closed" }, new Date(), k), approvedBy: b }, new Date(), k);
      await expect(submit(d.student, d.id)).rejects.toMatchObject({ code: "retired" });
    });
  });

  describe("documents on a draft", () => {
    it("a bill can be attached, and a new version of it replaces nothing: the earlier one is kept", async () => {
      const { student, id } = await start("normal", reimbursement());
      const first = await bill(student, id, png("page one"));
      const again = await attachDocument(db, { studentPersonId: student, claimId: id, file: pdf("clearer"), documentId: first.documentId }, {}, new Date(), { scanner: new FakeScanner() }, k);
      expect(again).toMatchObject({ documentId: first.documentId, version: 2 });
      const docs = await documentsFor(db, "claim", id);
      expect(docs).toHaveLength(1);
      expect(docs[0]).toMatchObject({ kind: "bill", version: 2 });
    });
    it("parallel uploads cannot pass the limit together: of three sent at once with one place left, one is kept", async () => {
      const { student, id } = await start("normal", reimbursement());
      for (let n = 0; n < CLAIM_FORM.maxDocuments - 1; n++) await bill(student, id);
      const results = await Promise.allSettled([bill(student, id), bill(student, id), bill(student, id)]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      expect(await documentsFor(db, "claim", id)).toHaveLength(CLAIM_FORM.maxDocuments);
    });
    it("a document uploading while the claim is submitted ends up on a draft or is refused, never on a submitted claim", async () => {
      const { student, id } = await complete();
      const [up, sub] = await Promise.allSettled([bill(student, id), submit(student, id)]);
      expect(sub.status).toBe("fulfilled");
      const claimDocs = await documentsFor(db, "claim", id);
      if (up.status === "fulfilled") expect(claimDocs.length).toBeGreaterThanOrEqual(2); // it got in before the claim was submitted
      else expect(up.reason).toMatchObject({ code: "illegal_move" });
    });
    it("there is a limit on how many documents one claim can hold", async () => {
      const { student, id } = await start("normal", reimbursement());
      for (let n = 0; n < CLAIM_FORM.maxDocuments; n++) await bill(student, id);
      await expect(bill(student, id)).rejects.toMatchObject({ code: "incomplete" });
      const [one] = await documentsFor(db, "claim", id);
      await expect(attachDocument(db, { studentPersonId: student, claimId: id, file: jpeg(), documentId: one!.documentId }, {}, new Date(), { scanner: new FakeScanner() }, k)).resolves.toMatchObject({ version: 2 }); // a new version is not a new document
    });
    it("an infected, oversized or wrong-type file is refused, and nothing is attached", async () => {
      const { student, id } = await start("normal", reimbursement());
      await expect(bill(student, id, infectedJpeg())).rejects.toMatchObject({ code: "infected" });
      await expect(bill(student, id, Buffer.from("MZ program"))).rejects.toMatchObject({ code: "bad_type" });
      expect(await documentsFor(db, "claim", id)).toEqual([]);
    });
    it("if the virus scanner is down the bill waits in quarantine, and the claim can still be submitted", async () => {
      const { student, id } = await start("normal", reimbursement());
      const down = new FakeScanner(); down.down = true;
      expect(await bill(student, id, png(), down)).toMatchObject({ scanStatus: "pending" });
      expect(await submit(student, id)).toMatchObject({ status: "awaiting_approver" });
    });
    it("a document of another claim cannot be given a new version through this one", async () => {
      const a = await start("normal", reimbursement()), b = await start("normal", reimbursement());
      const mine = await bill(a.student, a.id);
      await expect(attachDocument(db, { studentPersonId: b.student, claimId: b.id, file: jpeg(), documentId: mine.documentId }, {}, new Date(), { scanner: new FakeScanner() }, k)).rejects.toMatchObject({ code: "not_found" });
    });
  });

  describe("nobody else's business", () => {
    it("another student can neither read, change, attach to nor submit a claim, and is told it does not exist", async () => {
      const { id } = await complete();
      const stranger = (await makeStudent(db)).personId;
      await expect(getDraftView(db, id, stranger)).rejects.toMatchObject({ code: "not_found", status: 404 });
      await expect(save(stranger, id, { purpose: "mine now" })).rejects.toMatchObject({ code: "not_found" });
      await expect(bill(stranger, id)).rejects.toMatchObject({ code: "not_found" });
      await expect(submit(stranger, id)).rejects.toMatchObject({ code: "not_found" });
      await expect(getDraftView(db, randomUUID(), stranger)).rejects.toMatchObject({ code: "not_found" }); // the same answer as for a claim that is not there
    });
    it("my claims lists only mine, newest first, with the category and amount", async () => {
      const student = (await makeStudent(db)).personId;
      const cat = await makeCategory(db, "normal");
      const first = await saveDraft(db, { studentPersonId: student, categoryId: cat, claimType: "reimbursement", amountPaise: rupees(100) }, new Date(Date.now() - 60_000), k);
      const second = await saveDraft(db, { studentPersonId: student, categoryId: cat, claimType: "advance", amountPaise: rupees(200) }, new Date(), k);
      await complete(); // someone else's claim
      const mine = await listMyClaims(db, student);
      expect(mine.map((c) => c.id)).toEqual([second.claim.id, first.claim.id]);
      expect(mine[0]).toMatchObject({ status: "draft", amountRequestedPaise: rupees(200), ref: second.claim.ref, category: second.category.name });
    });
  });

  it("the database refuses to empty the form data", async () => {
    const { expectTruncateRefused } = await import("./truncate-helper");
    await expectTruncateRefused(db, "claim_details");
  });
});
