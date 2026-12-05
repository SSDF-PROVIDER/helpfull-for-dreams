import type { Pool } from "pg";
import type { Db } from "./db-types";
import { appendAudit } from "./audit";
import { CATEGORY_LIMITS, getCategoryVersion } from "./categories";
import type { CategoryVersion } from "./categories";
import { ClaimError, createDraft, getClaim, transition } from "./claims";
import type { Claim } from "./claims";
import { getKeys } from "./crypto";
import type { Keys } from "./crypto";
import { CURRENT_DECLARATION } from "./declaration";
import type { ClaimType } from "./domain";
import { documentsFor, uploadDocument } from "./documents";
import type { Uploaded } from "./documents";
import type { RequestCtx } from "./request-context";
import type { Scanner } from "./virus-scan";
import { studentClaimState } from "./lifecycle";
import { formatRupees } from "./money";
import { istDate } from "./time";
import { withTransaction } from "./tx";

/**
 * The claim form (issue #35, plan sections 4 and 13.1). A student saves a DRAFT as often as they like, then submits with
 * the declaration. The rules checked on submit about money and the student (allowance, bills, bank details) belong to
 * the real-time checks (#36); this file checks that the form itself is complete and sensible.
 */
export const CLAIM_FORM = { maxItems: 30, itemDescription: 100, purpose: 500, billNumber: 40, vendor: 100, maxDocuments: 10 } as const;
/** What a student can attach on the claim form. Completion proof and bank photos have their own screens. */
export const CLAIM_FORM_DOCUMENT_KINDS = ["bill", "claim_proof"] as const;

export interface ClaimItem { description: string; amountPaise: number }
export interface DraftInput {
  /** Needed for a new claim; a draft keeps the category and type it was started with. */
  categoryId?: string; claimType?: ClaimType;
  amountPaise?: number | null; purpose?: string; billNumber?: string; vendor?: string;
  /** YYYY-MM-DD, or "" to clear it. */
  billDate?: string; items?: ClaimItem[];
}
export interface ClaimDetails { purpose: string; billNumber: string; vendor: string; billDate: string | null; items: ClaimItem[]; declarationVersion: string | null; declarationAt: Date | null }
export interface DraftView { claim: Claim; details: ClaimDetails; category: CategoryVersion }

const total = (items: ClaimItem[]) => items.reduce((sum, i) => sum + i.amountPaise, 0);
const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s);

/** What is wrong with what the student typed, in plain words. Empty means it can be saved. */
export function draftProblems(i: DraftInput, now = new Date()): string[] {
  const F = CLAIM_FORM, out: string[] = [];
  const text = (v: string | undefined, label: string, max: number) => { if (v !== undefined && v.trim().length > max) out.push(`${label}: at most ${max} characters`); };
  text(i.purpose, "purpose", F.purpose); text(i.billNumber, "bill number", F.billNumber); text(i.vendor, "seller", F.vendor);
  if (i.amountPaise != null && (!Number.isSafeInteger(i.amountPaise) || i.amountPaise <= 0 || i.amountPaise > CATEGORY_LIMITS.maxPaiseCeiling)) out.push("amount: more than zero, and not more than the largest the fund pays");
  if (i.billDate !== undefined && i.billDate !== "") {
    if (!isDate(i.billDate)) out.push("bill date: use the date on the bill");
    else if (i.billDate > istDate(now)) out.push("bill date: cannot be in the future");
  }
  if (i.items !== undefined) {
    if (i.items.length > F.maxItems) out.push(`items: at most ${F.maxItems}`);
    i.items.forEach((item, n) => {
      if (!item.description.trim() || item.description.trim().length > F.itemDescription) out.push(`item ${n + 1}: describe it in 1 to ${F.itemDescription} characters`);
      if (!Number.isSafeInteger(item.amountPaise) || item.amountPaise <= 0) out.push(`item ${n + 1}: the price must be more than zero`);
    });
    if (out.length === 0 && i.items.length > 0 && i.amountPaise != null && i.amountPaise !== total(i.items)) out.push(`amount: it must equal the total of the items (${formatRupees(total(i.items))})`);
  }
  return out;
}

interface DetailsRow { purpose: string; bill_number: string; vendor: string; bill_date: string | null; items: ClaimItem[]; declaration_version: string | null; declaration_at: Date | null }
const toDetails = (r: DetailsRow | undefined): ClaimDetails => ({
  purpose: r?.purpose ?? "", billNumber: r?.bill_number ?? "", vendor: r?.vendor ?? "", billDate: r?.bill_date ?? null, items: r?.items ?? [],
  declarationVersion: r?.declaration_version ?? null, declarationAt: r?.declaration_at ?? null,
});
const DETAILS = "SELECT purpose, bill_number, vendor, to_char(bill_date, 'YYYY-MM-DD') AS bill_date, items, declaration_version, declaration_at FROM claim_details WHERE claim_id = $1";

/** A student's own claim with what they filled in. Someone else's claim is "not found", never revealed. */
export async function getDraftView(db: Db, claimId: string, studentPersonId: string): Promise<DraftView> {
  const claim = await getClaim(db, claimId);
  if (!claim || claim.studentPersonId !== studentPersonId) throw new ClaimError("not_found", "Unknown claim");
  const category = (await getCategoryVersion(db, claim.categoryVersionId))!;
  return { claim, details: toDetails((await db.query<DetailsRow>(DETAILS, [claimId])).rows[0]), category };
}

/** Writes the form fields onto a draft (only the ones given), keeping what was there for the rest. */
async function writeDetails(db: Db, claim: Claim, i: DraftInput, now: Date): Promise<void> {
  const have = toDetails((await db.query<DetailsRow>(DETAILS, [claim.id])).rows[0]);
  const items = i.items ?? have.items;
  const amount = items.length > 0 ? total(items) : i.amountPaise !== undefined ? i.amountPaise : claim.amountRequestedPaise; // the total of the items IS the amount
  await db.query(
    `INSERT INTO claim_details (claim_id, purpose, bill_number, vendor, bill_date, items, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7)
     ON CONFLICT (claim_id) DO UPDATE SET purpose = EXCLUDED.purpose, bill_number = EXCLUDED.bill_number, vendor = EXCLUDED.vendor, bill_date = EXCLUDED.bill_date, items = EXCLUDED.items, updated_at = EXCLUDED.updated_at`,
    [claim.id, (i.purpose ?? have.purpose).trim(), (i.billNumber ?? have.billNumber).trim(), (i.vendor ?? have.vendor).trim(), (i.billDate === undefined ? have.billDate : i.billDate || null), JSON.stringify(items.map((x) => ({ description: x.description.trim(), amountPaise: x.amountPaise }))), now],
  );
  if (amount !== claim.amountRequestedPaise) await db.query("UPDATE claims SET amount_requested_paise = $2 WHERE id = $1", [claim.id, amount]);
}

/**
 * Saves a draft: starts a new one (category and type needed) or updates the student's own draft. A draft keeps the
 * category it was started under. Nothing is checked about money here beyond sense; that happens when it is submitted.
 */
export async function saveDraft(
  pool: Pool, p: { studentPersonId: string; claimId?: string } & DraftInput, now = new Date(), keys: Keys = getKeys(),
): Promise<DraftView> {
  const problems = draftProblems(p, now);
  if (problems.length > 0) throw new ClaimError("incomplete", problems.join("; "));
  let claimId = p.claimId;
  if (!claimId) {
    if (!p.categoryId || !p.claimType) throw new ClaimError("incomplete", "Choose a category and the kind of claim first");
    claimId = (await createDraft(pool, { studentPersonId: p.studentPersonId, categoryId: p.categoryId, claimType: p.claimType }, now, keys)).id;
  }
  return withTransaction(pool, async (db) => {
    const claim = await getClaim(db, claimId!, { lock: true });
    if (!claim || claim.studentPersonId !== p.studentPersonId) throw new ClaimError("not_found", "Unknown claim");
    if (claim.status !== "draft") throw new ClaimError("illegal_move", "This claim is no longer a draft, so it cannot be changed");
    await writeDetails(db, claim, p, now);
    return getDraftView(db, claim.id, p.studentPersonId);
  });
}

/** What is still missing before a draft can be submitted. Empty means it is complete. */
export async function missingForSubmit(db: Db, view: DraftView): Promise<string[]> {
  const { claim, details, category } = view, out: string[] = [];
  if (claim.amountRequestedPaise === null) out.push("the amount");
  if (!details.purpose) out.push("what the claim is for");
  if (claim.claimType === "staged") out.push("the course end date (course claims are not open yet)");
  if (claim.claimType === "reimbursement") {
    if (!details.billNumber) out.push("the bill number");
    if (!details.vendor) out.push("who sold it (the seller)");
    if (!details.billDate) out.push("the date on the bill");
    // An emergency may follow with its proof within 7 days; everything else needs the bill attached now.
    if (!category.emergency && !(await documentsFor(db, "claim", claim.id)).some((d) => d.kind === "bill")) out.push("a photo or PDF of the bill");
  }
  return out;
}

/**
 * Submits a complete draft. The student must accept the CURRENT declaration; its version and the time are stored with
 * the claim, in the same transaction as the move to "submitted", and never change afterwards.
 */
export async function submitDraft(
  pool: Pool, p: { claimId: string; studentPersonId: string; declarationVersion: string; accepted: boolean }, now = new Date(), keys: Keys = getKeys(),
): Promise<Claim> {
  if (!p.accepted) throw new ClaimError("incomplete", "Please read and accept the declaration");
  if (p.declarationVersion !== CURRENT_DECLARATION) throw new ClaimError("incomplete", "The declaration has changed. Please read the new one and accept it");
  return withTransaction(pool, async (db) => {
    const claim = await getClaim(db, p.claimId, { lock: true });
    if (!claim || claim.studentPersonId !== p.studentPersonId) throw new ClaimError("not_found", "Unknown claim");
    if (claim.status !== "draft") throw new ClaimError("illegal_move", "This claim has already been submitted or closed");
    const state = await studentClaimState(db, p.studentPersonId, now);
    if (!state.eligible) throw new ClaimError("not_eligible", `You cannot claim now: ${state.reason}`);
    const missing = await missingForSubmit(db, await getDraftView(db, claim.id, p.studentPersonId));
    if (missing.length > 0) throw new ClaimError("incomplete", `Still needed: ${missing.join(", ")}`);
    await db.query("UPDATE claim_details SET declaration_version = $2, declaration_at = $3, updated_at = $3 WHERE claim_id = $1", [claim.id, p.declarationVersion, now]);
    await appendAudit(db, { actorPersonId: p.studentPersonId, actorRole: "student", action: "claim.declaration_accepted", entityType: "claim", entityId: claim.id, reason: p.declarationVersion }, keys);
    return (await transition(db, { claimId: claim.id, to: "submitted", actor: { kind: "student", personId: p.studentPersonId }, expectFrom: "draft" }, now, keys)).claim;
  });
}

/** A student's claims, newest first, with what each is for. (The full list and detail screens are issue #44.) */
export interface ClaimSummary { id: string; ref: string; status: Claim["status"]; amountRequestedPaise: number | null; category: string; createdAt: Date; submittedAt: Date | null }
export async function listMyClaims(db: Db, studentPersonId: string, limit = 20): Promise<ClaimSummary[]> {
  const { rows } = await db.query<{ id: string; ref: string; status: Claim["status"]; amount: string | null; category: string; created_at: Date; submitted_at: Date | null }>(
    `SELECT c.id, c.ref, c.status, c.amount_requested_paise AS amount, v.name AS category, c.created_at, c.submitted_at
       FROM claims c JOIN category_versions v ON v.id = c.category_version_id WHERE c.student_person_id = $1 ORDER BY c.created_at DESC LIMIT $2`, [studentPersonId, limit]);
  return rows.map((r) => ({ id: r.id, ref: r.ref, status: r.status, amountRequestedPaise: r.amount === null ? null : Number(r.amount), category: r.category, createdAt: r.created_at, submittedAt: r.submitted_at }));
}

/**
 * Attaches a bill or proof to the student's own DRAFT. Each file is a new document; give `documentId` to send a new
 * version of one already attached (the earlier version is kept). The file is checked and virus-scanned by the upload
 * service; if the scanner is down it waits in quarantine and the claim can still be submitted.
 */
export async function attachDocument(
  pool: Pool, p: { studentPersonId: string; claimId: string; file: Buffer; kind?: (typeof CLAIM_FORM_DOCUMENT_KINDS)[number]; documentId?: string },
  ctx: RequestCtx = {}, now = new Date(), deps: { scanner?: Scanner } = {}, keys: Keys = getKeys(),
): Promise<Uploaded> {
  const claim = await getClaim(pool, p.claimId);
  if (!claim || claim.studentPersonId !== p.studentPersonId) throw new ClaimError("not_found", "Unknown claim");
  if (claim.status !== "draft") throw new ClaimError("illegal_move", "This claim is no longer a draft, so documents cannot be added");
  const attached = await documentsFor(pool, "claim", p.claimId);
  if (p.documentId) {
    if (!attached.some((d) => d.documentId === p.documentId)) throw new ClaimError("not_found", "Unknown document");
  } else if (attached.length >= CLAIM_FORM.maxDocuments) {
    throw new ClaimError("incomplete", `At most ${CLAIM_FORM.maxDocuments} documents can be attached to one claim`);
  }
  return uploadDocument(pool, p.documentId
    ? { ownerPersonId: p.studentPersonId, uploadedBy: p.studentPersonId, documentId: p.documentId, file: p.file }
    : { ownerPersonId: p.studentPersonId, uploadedBy: p.studentPersonId, kind: p.kind ?? "bill", subjectType: "claim", subjectId: p.claimId, file: p.file },
  ctx, now, deps, keys);
}
