import type { Pool } from "pg";
import type { Db } from "./db-types";
import { appendAudit } from "./audit";
import { CATEGORY_LIMITS, currentVersion, getCategoryVersion, versionForNewClaim } from "./categories";
import type { CategoryVersion } from "./categories";
import { allowanceFor } from "./allowance";
import { overspentAdvance } from "./bill-checks";
import { uniqueViolation } from "./pg-errors";
import { blockFacts, blocksFor, lockStudentClaims } from "./claim-checks";
import { ClaimError, createDraft, getClaim, transition } from "./claims";
import { TAKES_DOCUMENTS } from "./claim-status";
import { billKey, checkAndFlag, claimFileHashes, lockFraudKeys } from "./fraud";
import { CLAIM_FORM } from "./claim-form-limits";
import { CLAIM_FORM_DOCUMENT_KINDS, DOCUMENT_WORDS, documentSlots, missingDocuments } from "./claim-documents";
import { openEmergency } from "./emergency";
import { routeClaim } from "./routing";
import type { Claim } from "./claims";
import { getKeys } from "./crypto";
import type { Keys } from "./crypto";
import { CURRENT_DECLARATION } from "./declaration";
import { EMERGENCY_KINDS, isCourseCategory } from "./domain";
import type { ClaimType, EmergencyKind } from "./domain";
import { documentsFor, uploadDocument } from "./documents";
import type { Uploaded } from "./documents";
import type { RequestCtx } from "./request-context";
import type { Scanner } from "./virus-scan";
import { AMOUNT_PROBLEM, formatRupees } from "./money";
import { ruleSetVersion } from "./settings";
import { deadlineAfterDays, istDate } from "./time";
import { laterSupportForNewClaim } from "./later-support";
import { instalmentProblems, scheduleTotal } from "./instalments";
import type { Instalment } from "./instalments";
import { withTransaction } from "./tx";

/**
 * The claim form (issue #35, plan sections 4 and 13.1). A student saves a DRAFT as often as they like, then submits with
 * the declaration. The rules checked on submit about money and the student (allowance, bills, bank details) belong to
 * the real-time checks (#36); this file checks that the form itself is complete and sensible.
 */
export { CLAIM_FORM } from "./claim-form-limits";
/** What a student can attach on the claim form. Completion proof and bank photos have their own screens. */
export { CLAIM_FORM_DOCUMENT_KINDS };
/** How far ahead a course end date may be. */
const COURSE_END_MAX_YEARS = 5;

export interface ClaimItem { description: string; amountPaise: number }
export interface DraftInput {
  /** Needed for a new claim; a draft keeps the category and type it was started with. */
  categoryId?: string; claimType?: ClaimType;
  amountPaise?: number | null; purpose?: string; billNumber?: string; vendor?: string;
  /** YYYY-MM-DD, or "" to clear it. */
  billDate?: string; items?: ClaimItem[];
  /** For a course (paid in two parts): YYYY-MM-DD, or "" to clear it. */
  courseEndDate?: string;
  /** For an emergency category: which kind of emergency it is. */
  emergencyKind?: EmergencyKind;
  /** A new reimbursement for what an advance's bill showed was spent over the amount paid (#72): that advance. */
  linkedClaimId?: string;
  /** Requirements v1.1 FR-05: what it costs in all, and money from elsewhere (null clears it). The amount asked is at most the shortfall. */
  totalCostPaise?: number | null; otherFundingPaise?: number | null; otherFundingNote?: string;
  /** FR-07: for a course, the institute's own payment dates and amounts (none, or 2 to 12). Their sum is the total cost. */
  instalments?: Instalment[];
  /** Approved later support this claim is for (FR-09). Only when starting a claim. */
  laterSupportId?: string;
}
export interface ClaimDetails {
  purpose: string; billNumber: string; vendor: string; billDate: string | null; courseEndDate: string | null; emergencyKind: EmergencyKind | null; items: ClaimItem[]; declarationVersion: string | null; declarationAt: Date | null;
  totalCostPaise: number | null; otherFundingPaise: number | null; otherFundingNote: string; instalments: Instalment[];
}
/** A course claim's two-part payment: the share paid first and when the proof of completion is due (set when it is submitted). */
export interface CourseTerms { firstPartPct: number; proofDueAt: Date }
export interface DraftView { claim: Claim; details: ClaimDetails; category: CategoryVersion; course: CourseTerms | null }

const total = (items: ClaimItem[]) => items.reduce((sum, i) => sum + i.amountPaise, 0);
const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s);

/** What is wrong with what the student typed, in plain words. Empty means it can be saved. */
export function draftProblems(i: DraftInput, now = new Date()): string[] {
  const F = CLAIM_FORM, out: string[] = [];
  const text = (v: string | undefined, label: string, max: number) => { if (v !== undefined && v.trim().length > max) out.push(`${label}: at most ${max} characters`); };
  text(i.purpose, "purpose", F.purpose); text(i.billNumber, "bill number", F.billNumber); text(i.vendor, "seller", F.vendor);
  if (i.amountPaise != null) {
    if (!Number.isSafeInteger(i.amountPaise)) out.push(`amount: ${AMOUNT_PROBLEM.format}`);
    else if (i.amountPaise <= 0) out.push(`amount: ${AMOUNT_PROBLEM.notPositive}`);
    else if (i.amountPaise > CATEGORY_LIMITS.maxPaiseCeiling) out.push(`amount: at most ${formatRupees(CATEGORY_LIMITS.maxPaiseCeiling)}, the largest the fund pays`);
  }
  if (i.billDate !== undefined && i.billDate !== "") {
    if (!isDate(i.billDate)) out.push("bill date: use the date on the bill");
    else if (i.billDate > istDate(now)) out.push("bill date: cannot be in the future");
  }
  if (i.courseEndDate !== undefined && i.courseEndDate !== "") {
    const limit = new Date(now.getTime()); limit.setUTCFullYear(limit.getUTCFullYear() + COURSE_END_MAX_YEARS);
    if (!isDate(i.courseEndDate)) out.push("course end date: use the date the course ends");
    else if (i.courseEndDate < istDate(now)) out.push("course end date: it cannot be in the past (the proof is due after the course ends)");
    else if (i.courseEndDate > istDate(limit)) out.push(`course end date: not more than ${COURSE_END_MAX_YEARS} years ahead`);
  }
  if (i.totalCostPaise != null && (!Number.isSafeInteger(i.totalCostPaise) || i.totalCostPaise <= 0)) out.push(`total cost: ${AMOUNT_PROBLEM.notPositive}`);
  if (i.otherFundingPaise != null && (!Number.isSafeInteger(i.otherFundingPaise) || i.otherFundingPaise < 0)) out.push("other funding: write 0 or more");
  text(i.otherFundingNote, "where the other money comes from", F.otherFundingNote);
  if (i.instalments !== undefined) out.push(...instalmentProblems(i.instalments));
  if (i.emergencyKind !== undefined && !EMERGENCY_KINDS.includes(i.emergencyKind)) out.push(`emergency kind: choose one of ${EMERGENCY_KINDS.join(", ").replaceAll("_", " ")}`);
  if (i.items !== undefined) {
    if (i.items.length > F.maxItems) out.push(`items: at most ${F.maxItems}`);
    i.items.forEach((item, n) => {
      if (!item.description.trim() || item.description.trim().length > F.itemDescription) out.push(`item ${n + 1}: describe it in 1 to ${F.itemDescription} characters`);
      if (!Number.isSafeInteger(item.amountPaise) || item.amountPaise <= 0) out.push(`item ${n + 1} price: ${AMOUNT_PROBLEM.notPositive}`);
    });
    if (out.length === 0 && i.items.length > 0 && i.amountPaise != null && i.amountPaise !== total(i.items)) out.push(`amount: it must equal the total of the items (${formatRupees(total(i.items))})`);
  }
  return out;
}

interface DetailsRow {
  purpose: string; bill_number: string; vendor: string; bill_date: string | null; course_end_date: string | null; emergency_kind: EmergencyKind | null; items: ClaimItem[]; declaration_version: string | null; declaration_at: Date | null;
  total_cost_paise: string | null; other_funding_paise: string | null; other_funding_note: string; instalments: Instalment[];
}
const num = (v: string | null | undefined) => (v == null ? null : Number(v));
const toDetails = (r: DetailsRow | undefined): ClaimDetails => ({
  purpose: r?.purpose ?? "", billNumber: r?.bill_number ?? "", vendor: r?.vendor ?? "", billDate: r?.bill_date ?? null, courseEndDate: r?.course_end_date ?? null, emergencyKind: r?.emergency_kind ?? null, items: r?.items ?? [],
  declarationVersion: r?.declaration_version ?? null, declarationAt: r?.declaration_at ?? null,
  totalCostPaise: num(r?.total_cost_paise), otherFundingPaise: num(r?.other_funding_paise), otherFundingNote: r?.other_funding_note ?? "", instalments: r?.instalments ?? [],
});
const DETAILS = "SELECT purpose, bill_number, vendor, to_char(bill_date, 'YYYY-MM-DD') AS bill_date, to_char(course_end_date, 'YYYY-MM-DD') AS course_end_date, emergency_kind, items, declaration_version, declaration_at, total_cost_paise, other_funding_paise, other_funding_note, instalments FROM claim_details WHERE claim_id = $1";

/** A student's own claim with what they filled in. Someone else's claim is "not found", never revealed. */
export async function getDraftView(db: Db, claimId: string, studentPersonId: string): Promise<DraftView> {
  const claim = await getClaim(db, claimId);
  if (!claim || claim.studentPersonId !== studentPersonId) throw new ClaimError("not_found", "Unknown claim");
  const category = (await getCategoryVersion(db, claim.categoryVersionId))!;
  const terms = (await db.query<{ first_part_pct: number | null; proof_due_at: Date | null }>("SELECT first_part_pct, proof_due_at FROM claims WHERE id = $1", [claimId])).rows[0]!;
  return { claim, details: toDetails((await db.query<DetailsRow>(DETAILS, [claimId])).rows[0]), category, course: terms.first_part_pct === null ? null : { firstPartPct: terms.first_part_pct, proofDueAt: terms.proof_due_at! } };
}

/** Writes the form fields onto a draft (only the ones given), keeping what was there for the rest. */
async function writeDetails(db: Db, claim: Claim, i: DraftInput, now: Date): Promise<void> {
  const have = toDetails((await db.query<DetailsRow>(DETAILS, [claim.id])).rows[0]);
  const items = i.items ?? have.items;
  // A new amount with items already saved would be silently replaced by their total: say so instead.
  if (i.items === undefined && i.amountPaise != null && have.items.length > 0 && i.amountPaise !== total(have.items)) {
    throw new ClaimError("incomplete", `The amount is the total of your items (${formatRupees(total(have.items))}). Remove the items to type a different amount.`);
  }
  const amount = items.length > 0 ? total(items) : i.amountPaise !== undefined ? i.amountPaise : claim.amountRequestedPaise; // the total of the items IS the amount
  // Institute dates belong to a course only; with them, the total cost IS their sum.
  const instalments = claim.claimType === "staged" ? i.instalments ?? have.instalments : [];
  const totalCost = instalments.length > 0 ? scheduleTotal(instalments) : i.totalCostPaise !== undefined ? i.totalCostPaise : have.totalCostPaise;
  const otherFunding = i.otherFundingPaise !== undefined ? i.otherFundingPaise : have.otherFundingPaise;
  if (totalCost != null && otherFunding != null && otherFunding >= totalCost) throw new ClaimError("incomplete", "other funding: it must be less than the total cost, or the fund has nothing to cover");
  await db.query(
    `INSERT INTO claim_details (claim_id, purpose, bill_number, vendor, bill_date, course_end_date, emergency_kind, items, updated_at, total_cost_paise, other_funding_paise, other_funding_note, instalments) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
     ON CONFLICT (claim_id) DO UPDATE SET purpose = EXCLUDED.purpose, bill_number = EXCLUDED.bill_number, vendor = EXCLUDED.vendor, bill_date = EXCLUDED.bill_date, course_end_date = EXCLUDED.course_end_date, emergency_kind = EXCLUDED.emergency_kind, items = EXCLUDED.items, updated_at = EXCLUDED.updated_at,
       total_cost_paise = EXCLUDED.total_cost_paise, other_funding_paise = EXCLUDED.other_funding_paise, other_funding_note = EXCLUDED.other_funding_note, instalments = EXCLUDED.instalments`,
    [claim.id, (i.purpose ?? have.purpose).trim(), (i.billNumber ?? have.billNumber).trim(), (i.vendor ?? have.vendor).trim(), (i.billDate === undefined ? have.billDate : i.billDate || null), (i.courseEndDate === undefined ? have.courseEndDate : i.courseEndDate || null), i.emergencyKind ?? have.emergencyKind, JSON.stringify(items.map((x) => ({ description: x.description.trim(), amountPaise: x.amountPaise }))), now,
      totalCost, otherFunding, (i.otherFundingNote ?? have.otherFundingNote).trim(), JSON.stringify(instalments.map((x) => ({ dueOn: x.dueOn, amountPaise: x.amountPaise })))],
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
  let link: { advanceId: string } | null = null;
  if (!claimId) {
    if (!p.categoryId || !p.claimType) throw new ClaimError("incomplete", "Choose a category and the kind of claim first");
    if (p.linkedClaimId) {
      // The difference on an overspent advance: a reimbursement in the same category, at most the difference (checked at submit).
      const over = await overspentAdvance(pool, p.studentPersonId, p.linkedClaimId);
      const cat = over && await getCategoryVersion(pool, over.categoryVersionId);
      if (!over || !cat) throw new ClaimError("not_found", "That advance has no difference to claim");
      if (p.claimType !== "reimbursement" || cat.categoryId !== p.categoryId) throw new ClaimError("incomplete", `The difference on ${over.ref} is claimed as a reimbursement in the same category`);
      link = { advanceId: p.linkedClaimId };
    }
    // The live checks on opening: a student who is blocked cannot even start (an emergency is not blocked by bills).
    const category = await currentVersion(pool, p.categoryId);
    const blocks = blocksFor(await blockFacts(pool, p.studentPersonId, now), { claimType: p.claimType, emergency: category?.emergency });
    if (category && blocks.length > 0) throw new ClaimError("not_eligible", blocks.map((b) => b.message).join(" "));
    // Checked before the draft exists too, so a refused one leaves no empty draft behind (and again, locked, below).
    if (p.laterSupportId) await laterSupportForNewClaim(pool, { laterSupportId: p.laterSupportId, studentPersonId: p.studentPersonId, categoryId: p.categoryId });
    claimId = (await createDraft(pool, { studentPersonId: p.studentPersonId, categoryId: p.categoryId, claimType: p.claimType }, now, keys)).id;
  }
  return withTransaction(pool, async (db) => {
    const claim = await getClaim(db, claimId!, { lock: true });
    if (!claim || claim.studentPersonId !== p.studentPersonId) throw new ClaimError("not_found", "Unknown claim");
    if (claim.status !== "draft") throw new ClaimError("illegal_move", "This claim is no longer a draft, so it cannot be changed");
    // Approved later support (FR-09): only when the draft is started, in its category, once.
    if (!p.claimId && p.laterSupportId) {
      await lockStudentClaims(db, p.studentPersonId);
      await laterSupportForNewClaim(db, { laterSupportId: p.laterSupportId, studentPersonId: p.studentPersonId, categoryId: p.categoryId! });
      await db.query("UPDATE claims SET later_support_id = $2 WHERE id = $1", [claim.id, p.laterSupportId]);
    }
    if (link) {
      try {
        await db.query("UPDATE claims SET linked_claim_id = $2 WHERE id = $1", [claim.id, link.advanceId]);
      } catch (e) {
        if (uniqueViolation(e) === "claims_one_linked") throw new ClaimError("incomplete", "The difference on that advance is already claimed");
        throw e;
      }
    }
    await writeDetails(db, claim, p, now);
    return getDraftView(db, claim.id, p.studentPersonId);
  });
}

/** What is still missing before a draft can be submitted. Empty means it is complete. */
export async function missingForSubmit(db: Db, view: DraftView, now = new Date()): Promise<string[]> {
  const { claim, details, category } = view, out: string[] = [];
  if (claim.amountRequestedPaise === null) out.push("the amount");
  if (!details.purpose) out.push("what the claim is for");
  if (claim.claimType === "staged" && !details.courseEndDate) out.push("the date the course ends");
  // FR-05: the fund covers at most what is left after the other money.
  if (details.totalCostPaise != null && claim.amountRequestedPaise != null) {
    const gap = details.totalCostPaise - (details.otherFundingPaise ?? 0);
    if (claim.amountRequestedPaise > gap) out.push(`an amount of at most ${formatRupees(gap)}: the total cost less the other money`);
  }
  if (details.instalments.length > 0 && details.courseEndDate && details.instalments[details.instalments.length - 1]!.dueOn < istDate(now)) out.push("institute dates still to come (the last one has passed)");
  if (category.emergency) {
    // An emergency may be sent first and proved afterwards (a few days, from the claim page): only the kind is needed now.
    if (!details.emergencyKind) out.push("what kind of emergency it is");
  } else if (claim.claimType === "reimbursement") {
    if (!details.billNumber) out.push("the bill number");
    if (!details.vendor) out.push("who sold it (the seller)");
    if (!details.billDate) out.push("the date on the bill");
  }
  // The documents the claim needs (claim-documents.ts: the bill, a course's certificate, a quotation when the category asks).
  const missing = missingDocuments({ emergency: category.emergency, course: isCourseCategory(category), quotationRequired: category.quotationRequired }, claim.claimType, (await documentsFor(db, "claim", claim.id)).map((d) => d.kind));
  for (const kind of missing) out.push(`a photo or PDF of the ${DOCUMENT_WORDS[kind].toLowerCase()}`);
  return out;
}

/**
 * Submits a complete draft. The student must accept the CURRENT declaration; its version and the time are stored with
 * the claim, in the same transaction as the move to "submitted", and never change afterwards.
 */
export async function submitDraft(
  pool: Pool, p: { claimId: string; studentPersonId: string; declarationVersion: string; accepted: boolean }, now = new Date(), keys: Keys = getKeys(),
): Promise<Claim & Partial<CourseTerms>> {
  if (!p.accepted) throw new ClaimError("incomplete", "Please read and accept the declaration");
  if (p.declarationVersion !== CURRENT_DECLARATION) throw new ClaimError("incomplete", "The declaration has changed. Please read the new one and accept it");
  return withTransaction(pool, async (db) => {
    await lockStudentClaims(db, p.studentPersonId); // two tabs at once take this in turn, so each limit is checked on the true state
    const claim = await getClaim(db, p.claimId, { lock: true });
    if (!claim || claim.studentPersonId !== p.studentPersonId) throw new ClaimError("not_found", "Unknown claim");
    if (claim.status !== "draft") throw new ClaimError("illegal_move", "This claim has already been submitted or closed");
    const started = await getDraftView(db, claim.id, p.studentPersonId);
    // A claim is judged by the category as it is when it is SUBMITTED (like the rules): a Max or flag changed while the draft sat
    // open applies, and the claim then keeps this version. A category retired meanwhile, or one that no longer allows this kind, stops it here.
    const category = await versionForNewClaim(db, started.category.categoryId, claim.claimType, now);
    const view = { ...started, category };
    // The live checks again, inside the transaction: the student may have been blocked since they opened the form.
    const blocks = blocksFor(await blockFacts(db, p.studentPersonId, now), { claimType: claim.claimType, emergency: view.category.emergency });
    if (blocks.length > 0) throw new ClaimError("not_eligible", blocks.map((b) => b.message).join(" "));
    const missing = await missingForSubmit(db, view, now);
    if (missing.length > 0) throw new ClaimError("incomplete", `Still needed: ${missing.join(", ")}`);
    // The difference on an overspent advance (#72): no more than the bill was over what was paid.
    const linked = (await db.query<{ linked_claim_id: string | null }>("SELECT linked_claim_id FROM claims WHERE id = $1", [claim.id])).rows[0]!.linked_claim_id;
    if (linked) {
      const over = await overspentAdvance(db, p.studentPersonId, linked);
      if (over && claim.amountRequestedPaise! > over.excessPaise) throw new ClaimError("incomplete", `The difference on ${over.ref} is at most ${formatRupees(over.excessPaise)}`);
    }
    // A claim for approved later support (FR-09) asks for no more than was agreed.
    const later = (await db.query<{ amount_paise: string }>("SELECT l.amount_paise FROM claims c JOIN later_support l ON l.id = c.later_support_id WHERE c.id = $1", [claim.id])).rows[0];
    if (later && claim.amountRequestedPaise! > Number(later.amount_paise)) throw new ClaimError("incomplete", `The later support agreed is up to ${formatRupees(Number(later.amount_paise))}`);
    // The amount must fit what is left of the category's Max for this period (claims already submitted count; this draft does not).
    const allowance = await allowanceFor(db, p.studentPersonId, view.category, now, { exceptClaimId: claim.id });
    if (claim.amountRequestedPaise! > allowance.leftPaise) {
      throw new ClaimError("incomplete", `This is ${formatRupees(claim.amountRequestedPaise! - allowance.leftPaise)} more than you can still claim in ${view.category.name}: ${formatRupees(allowance.leftPaise)} left of ${formatRupees(allowance.maxPaise)}`);
    }
    if (category.id !== claim.categoryVersionId) await db.query("UPDATE claims SET category_version_id = $2 WHERE id = $1", [claim.id, category.id]);
    // This claim's files and bill, for the fraud checks. Taking a lock for each first means a claim carrying the same file or the same bill,
    // submitted at the same moment, waits: the second then sees the first as submitted and is flagged.
    const key = billKey({ billNumber: view.details.billNumber, vendor: view.details.vendor, amountPaise: claim.amountRequestedPaise });
    await lockFraudKeys(db, [...(await claimFileHashes(db, claim.id)), key]);
    await db.query("UPDATE claim_details SET declaration_version = $2, declaration_at = $3, bill_key = $4, updated_at = $3 WHERE claim_id = $1", [claim.id, p.declarationVersion, now, key]);
    await appendAudit(db, { actorPersonId: p.studentPersonId, actorRole: "student", action: "claim.declaration_accepted", entityType: "claim", entityId: claim.id, reason: p.declarationVersion }, keys);
    await transition(db, { claimId: claim.id, to: "submitted", actor: { kind: "student", personId: p.studentPersonId }, expectFrom: "draft" }, now, keys);
    // The fraud checks: a hit moves the claim on to FLAGGED, with what it matched kept for the approver.
    const checked = await checkAndFlag(db, claim.id, now, keys);
    // Then routing: approved automatically (and handed to the funds step), or put in the queue of an approver or a sponsor.
    const { claim: submitted } = await routeClaim(db, claim.id, checked.hits, now, keys);
    if (view.category.emergency) await openEmergency(db, submitted, now); // starts the time to send proof
    if (claim.claimType === "staged") {
      // A course is paid in two parts: the share paid first, and when the proof of completion is due, both from the rules in force now.
      const rules = (await ruleSetVersion(db, submitted.ruleVersion))!.values;
      const proofDueAt = deadlineAfterDays(new Date(`${view.details.courseEndDate}T00:00:00+05:30`), rules.course_proof_due_days);
      await db.query("UPDATE claims SET first_part_pct = $2, proof_due_at = $3 WHERE id = $1", [claim.id, rules.course_first_part_pct, proofDueAt]);
      return { ...submitted, firstPartPct: rules.course_first_part_pct, proofDueAt };
    }
    return submitted;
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
 * Attaches a bill or proof to the student's own DRAFT, or to a claim the approver asked a question about (to send with the answer). Each file is a new document; give `documentId` to send a new
 * version of one already attached (the earlier version is kept). The file is checked and virus-scanned by the upload
 * service; if the scanner is down it waits in quarantine and the claim can still be submitted.
 */
export async function attachDocument(
  pool: Pool, p: { studentPersonId: string; claimId: string; file: Buffer; kind?: (typeof CLAIM_FORM_DOCUMENT_KINDS)[number]; documentId?: string },
  ctx: RequestCtx = {}, now = new Date(), deps: { scanner?: Scanner } = {}, keys: Keys = getKeys(),
): Promise<Uploaded> {
  // Everything is checked inside the upload's own transaction, holding the claim's row lock: submitting (which takes the same lock)
  // and other uploads take turns, so a document never lands on a claim that was just submitted and the cap cannot be passed.
  const guard = async (db: Db) => {
    const claim = await getClaim(db, p.claimId, { lock: true });
    if (!claim || claim.studentPersonId !== p.studentPersonId) throw new ClaimError("not_found", "Unknown claim");
    if (!TAKES_DOCUMENTS.includes(claim.status)) throw new ClaimError("illegal_move", "Documents can no longer be added to this claim");
    // After submitting, what was sent stays as it was: a new document may be added, an old one is not replaced.
    if (p.documentId && claim.status !== "draft") throw new ClaimError("illegal_move", "A document already sent cannot be replaced. Add a new one instead");
    // A new file is of a kind this claim takes (a proof, sent with an answer, fits any claim).
    if (!p.documentId && p.kind && p.kind !== "claim_proof") {
      const category = (await getCategoryVersion(db, claim.categoryVersionId))!;
      if (!documentSlots({ emergency: category.emergency, course: isCourseCategory(category), quotationRequired: category.quotationRequired }, claim.claimType).some((x) => x.kind === p.kind)) {
        throw new ClaimError("incomplete", `This kind of claim does not take a ${DOCUMENT_WORDS[p.kind].toLowerCase()}`);
      }
    }
    const attached = await documentsFor(db, "claim", p.claimId);
    if (p.documentId) {
      if (!attached.some((d) => d.documentId === p.documentId)) throw new ClaimError("not_found", "Unknown document");
    } else if (attached.length >= CLAIM_FORM.maxDocuments) {
      throw new ClaimError("incomplete", `At most ${CLAIM_FORM.maxDocuments} documents can be attached to one claim`);
    }
  };
  return uploadDocument(pool, p.documentId
    ? { ownerPersonId: p.studentPersonId, uploadedBy: p.studentPersonId, documentId: p.documentId, file: p.file, guard }
    : { ownerPersonId: p.studentPersonId, uploadedBy: p.studentPersonId, kind: p.kind ?? "bill", subjectType: "claim", subjectId: p.claimId, file: p.file, guard },
  ctx, now, deps, keys);
}

/** Advances that were paid and whose bill is still to come (or is overdue), for "Bills due" on the home page. */
export interface BillDue { id: string; ref: string; category: string; amountPaise: number | null; overdue: boolean; dueAt: Date | null; clockPaused: boolean }
export async function listBillsDue(db: Db, studentPersonId: string, now = new Date()): Promise<BillDue[]> {
  const { rows } = await db.query<{ id: string; ref: string; category: string; amount: string | null; status: string; bill_due_at: Date | null; bill_clock_paused_at: Date | null }>(
    `SELECT c.id, c.ref, v.name AS category, c.amount_requested_paise AS amount, c.status, c.bill_due_at, c.bill_clock_paused_at
       FROM claims c JOIN category_versions v ON v.id = c.category_version_id
      WHERE c.student_person_id = $1 AND c.claim_type = 'advance' AND c.status IN ('paid', 'bill_overdue') ORDER BY (c.status = 'bill_overdue') DESC, c.created_at`, [studentPersonId]);
  return rows.map((r) => ({
    id: r.id, ref: r.ref, category: r.category, amountPaise: r.amount === null ? null : Number(r.amount),
    overdue: r.bill_due_at === null ? r.status === "bill_overdue" : !r.bill_clock_paused_at && r.bill_due_at <= now, dueAt: r.bill_due_at, clockPaused: r.bill_clock_paused_at !== null,
  }));
}
