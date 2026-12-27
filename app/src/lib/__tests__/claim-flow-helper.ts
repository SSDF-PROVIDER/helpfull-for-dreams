import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { approveCategoryChange, proposeCategoryChange } from "../categories";
import type { CategoryData } from "../categories";
import { attachDocument, saveDraft, submitDraft } from "../claim-form";
import type { DraftInput } from "../claim-form";
import { moveClaim } from "../claims";
import { STUDENT_MOVES } from "../claim-status";
import type { ClaimStatus } from "../claim-status";
import { CURRENT_DECLARATION } from "../declaration";
import type { SupportPeriod } from "../domain";
import { rupees } from "../money";
import { DAY_MS, istDate } from "../time";
import { FakeScanner } from "../virus-scan";
import { png } from "./files";
import { k } from "./helpers";
import { makeStaff, makeStudent } from "./students-helper";

/** A new category in force, with the period and Max the test needs (names are unique, so runs never clash). */
export async function categoryWith(db: Pool, o: { period?: SupportPeriod; maxRupees?: number; minRupees?: number; typicalRupees?: number; claimTypes?: CategoryData["claimTypes"]; emergency?: boolean; health?: boolean; openFrom?: string; openUntil?: string; quotationRequired?: boolean; reviewCycle?: CategoryData["reviewCycle"]; reviewDay?: number } = {}): Promise<string> {
  const [a, b] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")];
  const max = o.maxRupees ?? 100_000;
  const id = await proposeCategoryChange(db, { proposedBy: a, op: "create", reason: "test", data: {
    name: `Flow ${randomUUID().slice(0, 8)}`, group: "Test", description: "", supportPeriod: o.period ?? "per_incident",
    minPaise: rupees(o.minRupees ?? Math.min(100, max)), typicalPaise: rupees(o.typicalRupees ?? Math.min(1000, max)), maxPaise: rupees(max),
    claimTypes: o.claimTypes ?? ["reimbursement", "advance"], health: o.health ?? false, emergency: o.emergency ?? false,
    openFrom: o.openFrom ?? null, openUntil: o.openUntil ?? null,
    quotationRequired: o.quotationRequired ?? false, reviewCycle: o.reviewCycle ?? null, reviewDay: o.reviewDay ?? null,
  } }, new Date(), k);
  return (await approveCategoryChange(db, { id, approvedBy: b }, new Date(), k)).categoryId;
}

/** For a course category: a course can be paid in two parts, or paid back in one payment. */
export const COURSE_TYPES: CategoryData["claimTypes"] = ["reimbursement", "advance", "staged"];

export const student = async (db: Pool) => (await makeStudent(db)).personId;

/** A course end date a few months from today (never a fixed date, which would become the past). */
export const courseEnd = (daysAhead = 120): string => istDate(new Date(Date.now() + daysAhead * DAY_MS));

/** A bill number nobody else has used (the test database keeps its rows, and the fraud check would flag a repeat). */
export const uniqueBill = (): string => `INV-${randomUUID().slice(0, 8)}`;

/** A complete draft of the given kind (an advance needs only an amount and a purpose; a course also its end date). */
export function draftInput(claimType: "reimbursement" | "advance" | "staged", amountRupees: number, at = new Date()): DraftInput {
  const base = { amountPaise: rupees(amountRupees), purpose: "Test claim" };
  return claimType === "staged" ? { ...base, courseEndDate: courseEnd() } : claimType === "reimbursement" ? { ...base, billNumber: uniqueBill(), vendor: "Store", billDate: istDate(at) } : base;
}

/** Saves and submits a claim of a kind that needs no documents (an advance or a course). */
export async function submittedClaim(db: Pool, studentId: string, categoryId: string, claimType: "advance" | "staged", amountRupees = 500, at = new Date()) {
  const view = await saveDraft(db, { studentPersonId: studentId, categoryId, claimType, ...draftInput(claimType, amountRupees, at) }, at, k);
  const claim = await submitDraft(db, { claimId: view.claim.id, studentPersonId: studentId, declarationVersion: CURRENT_DECLARATION, accepted: true }, at, k);
  return claim;
}

/** A complete reimbursement draft with its bill attached (not yet submitted). */
export async function readyReimbursement(db: Pool, studentId: string, categoryId: string, amountRupees: number, at = new Date()) {
  const view = await saveDraft(db, { studentPersonId: studentId, categoryId, claimType: "reimbursement", ...draftInput("reimbursement", amountRupees, at) }, at, k);
  await attachDocument(db, { studentPersonId: studentId, claimId: view.claim.id, file: png() }, {}, at, { scanner: new FakeScanner() }, k);
  return view;
}

/** Moves a claim along statuses, one real move at a time (the student makes the student's moves, the system the rest). */
export async function walk(db: Pool, claimId: string, studentId: string, ...path: ClaimStatus[]): Promise<void> {
  let from: ClaimStatus | null = null;
  for (const to of path) {
    const row = (await db.query<{ status: ClaimStatus }>("SELECT status FROM claims WHERE id = $1", [claimId])).rows[0]!;
    from = row.status;
    if (from === to) continue; // routing may already have put the claim there (waiting for an approver)
    const byStudent = STUDENT_MOVES.has(`${from}>${to}`);
    await moveClaim(db, { claimId, to, actor: byStudent ? { kind: "student", personId: studentId } : { kind: "system" } }, new Date(), k);
  }
}

/** The ways to reach a status from "waiting for an approver" (where routing puts an advance above its Min), for tests that need a claim in that status. */
export const ADVANCE_PATH: Partial<Record<ClaimStatus, ClaimStatus[]>> = {
  awaiting_approver: ["awaiting_approver"], approved: ["awaiting_approver", "approved"], ready_to_pay: ["awaiting_approver", "approved", "ready_to_pay"],
  paid: ["awaiting_approver", "approved", "ready_to_pay", "paid_unconfirmed", "paid"],
  bill_overdue: ["awaiting_approver", "approved", "ready_to_pay", "paid_unconfirmed", "paid", "bill_overdue"],
  bill_submitted: ["awaiting_approver", "approved", "ready_to_pay", "paid_unconfirmed", "paid", "bill_submitted"],
  bill_verified: ["awaiting_approver", "approved", "ready_to_pay", "paid_unconfirmed", "paid", "bill_submitted", "bill_verified"],
  settled: ["awaiting_approver", "approved", "ready_to_pay", "paid_unconfirmed", "paid", "bill_submitted", "bill_verified", "settled"],
  rejected: ["awaiting_approver", "rejected"], cancelled: ["cancelled"], returned: ["awaiting_approver", "approved", "ready_to_pay", "paid_unconfirmed", "paid", "bill_overdue", "returned"],
  adjusted: ["awaiting_approver", "approved", "ready_to_pay", "paid_unconfirmed", "paid", "bill_overdue", "adjusted"],
  written_off: ["awaiting_approver", "approved", "ready_to_pay", "paid_unconfirmed", "paid", "bill_overdue", "written_off"],
};
