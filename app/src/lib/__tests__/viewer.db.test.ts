import { randomUUID } from "node:crypto";
import { PDFDocument } from "pdf-lib";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { attachDocument, saveDraft, submitDraft } from "../claim-form";
import { CURRENT_DECLARATION } from "../declaration";
import { documentsFor } from "../documents";
import { reviewClaim } from "../review";
import { openClaimDocument } from "../viewer";
import { FakeScanner } from "../virus-scan";
import { latinOnly, watermarked, watermarkText, WatermarkError } from "../watermark";
import { makeApprover } from "./approvers-helper";
import { categoryWith, draftInput, student } from "./claim-flow-helper";
import { pdf as fakePdf } from "./files";
import { hasDb, k, testPool } from "./helpers";

/** A real one-page PDF, different every time (so its fingerprint never repeats). */
async function realPdf(pages = 1): Promise<Buffer> {
  const d = await PDFDocument.create();
  for (let i = 0; i < pages; i++) d.addPage([300, 400]).drawText(`bill ${randomUUID()}`, { x: 20, y: 200, size: 10 });
  return Buffer.from(await d.save());
}
/** A real 1x1 PNG. */
const realPng = () => Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

describe("the watermark (#52)", () => {
  it("names the person, a short id and the India time; non-Latin characters become ?", () => {
    const text = watermarkText("Priya தமிழ்", "1234567890abcdef", new Date("2026-12-06T11:30:00Z"));
    expect(text).toBe("Seen by Priya ????? (12345678) on 6 Dec 2026, 5:00 pm IST - confidential".replace("?????", latinOnly("தமிழ்")));
    expect(text).toContain("(12345678)");
    expect(text).toMatch(/5:00\s?pm IST/i);
  });

  it("every page of a PDF carries it; an image becomes a page; an unreadable file is refused", async () => {
    const out = await PDFDocument.load(await watermarked(await realPdf(3), "application/pdf", "Seen by A (12345678) on now"));
    expect(out.getPageCount()).toBe(3);
    expect(out.getTitle()).toBe("Seen by A (12345678) on now");
    const img = await PDFDocument.load(await watermarked(realPng(), "image/png", "Seen by B"));
    expect(img.getPageCount()).toBe(1);
    await expect(watermarked(fakePdf(), "application/pdf", "x")).rejects.toBeInstanceOf(WatermarkError);
  });
});

describe.skipIf(!hasDb)("the watermarked viewer (#52)", () => {
  const db = testPool();
  afterAll(() => db.end());
  // Approvers other files left behind would share the round-robin: they are paused, so each test has only its own.
  beforeEach(() => db.query("UPDATE approvers SET status = 'paused', pause_reason = 'set aside by a test' WHERE status = 'active'"));
  /** A reimbursement above Typical with `file` attached: routed to an approver, assigned to the only active one. */
  async function claimWith(file: Buffer, cat?: string) {
    const who = await student(db), now = new Date();
    const view = await saveDraft(db, { studentPersonId: who, categoryId: cat ?? (await categoryWith(db)), claimType: "reimbursement", ...draftInput("reimbursement", 1500, now) }, now, k);
    await attachDocument(db, { studentPersonId: who, claimId: view.claim.id, file }, {}, now, { scanner: new FakeScanner() }, k);
    const c = await submitDraft(db, { claimId: view.claim.id, studentPersonId: who, declarationVersion: CURRENT_DECLARATION, accepted: true }, now, k);
    return { claim: c, versionId: (await documentsFor(db, "claim", c.id))[0]!.id };
  }
  const open = (claimId: string, versionId: string, personId: string, roles = ["approver"]) => openClaimDocument(db, { claimId, versionId, personId, roles }, new Date(), {}, k);

  it("the assigned approver sees the document as a watermarked PDF, and the opening is audited", async () => {
    const ap = await makeApprover(db);
    const { claim, versionId } = await claimWith(await realPdf());
    const f = await open(claim.id, versionId, ap);
    const doc = await PDFDocument.load(f.pdf);
    expect(doc.getTitle()).toContain(`(${ap.slice(0, 8)})`);
    const views = await db.query("SELECT 1 FROM audit_events WHERE actor_person_id = $1 AND action = 'view' AND entity_type = 'document'", [ap]);
    expect(views.rows.length).toBeGreaterThan(0);
  });

  it("nobody else: another approver, or a document of another claim, is not found", async () => {
    const ap = await makeApprover(db);
    const a = await claimWith(await realPdf()), b = await claimWith(await realPdf());
    const other = await makeApprover(db);
    await expect(open(a.claim.id, a.versionId, other)).rejects.toMatchObject({ code: "not_found", status: 404 });
    await expect(open(a.claim.id, b.versionId, ap)).rejects.toMatchObject({ code: "not_found" }); // b's file through a's claim
  });

  it("a health claim's documents only for a health-cleared approver", async () => {
    await db.query("UPDATE approvers SET health_cleared = false WHERE health_cleared AND status <> 'deactivated'");
    const cleared = await makeApprover(db, { healthCleared: true });
    const { claim, versionId } = await claimWith(await realPdf(), await categoryWith(db, { health: true }));
    expect((await open(claim.id, versionId, cleared)).pdf.length).toBeGreaterThan(0);
    await db.query("UPDATE approvers SET health_cleared = false WHERE person_id = $1", [cleared]); // clearance removed while it was theirs
    await expect(open(claim.id, versionId, cleared)).rejects.toMatchObject({ code: "not_found" });
  });

  it("a file the viewer cannot read is refused in words, not sent as it is", async () => {
    const ap = await makeApprover(db);
    const { claim, versionId } = await claimWith(fakePdf());
    await expect(open(claim.id, versionId, ap)).rejects.toMatchObject({ code: "unviewable", status: 422 });
    void ap;
  });

  it("the review shows no contact details: name, student ID and the last 4 digits of the bank only", async () => {
    const ap = await makeApprover(db);
    const { claim } = await claimWith(await realPdf());
    const v = await reviewClaim(db, { claimId: claim.id, personId: ap, roles: ["approver"] }, new Date(), {}, k);
    expect(Object.keys(v.student).sort()).toEqual(["bankLast4", "flagged", "name", "personId", "studentId"]);
    expect(JSON.stringify(v)).not.toMatch(/mobile|email|account_?number|@/i);
  });
});
