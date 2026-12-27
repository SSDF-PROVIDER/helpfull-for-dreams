import type { Pool } from "pg";
import { appendAudit } from "./audit";
import { getCategoryVersion } from "./categories";
import { getClaim } from "./claims";
import { AWAITING_DECISION } from "./claim-status";
import type { ClaimStatus } from "./claim-status";
import { getKeys } from "./crypto";
import type { Keys } from "./crypto";
import type { Db } from "./db-types";
import { DomainError } from "./domain-error";
import { notify } from "./notifications";
import { getFields } from "./personal-data";
import { withTransaction } from "./tx";

/**
 * Reviewers (requirements v1.1, section 2: "contributor / reviewer: restricted access to assigned funds or cases
 * only"). A sponsor asks a reviewer to advise on one claim. The reviewer then reads that claim, and only while the
 * ask is open, and answers once: approve, decline or not sure, with a note. The advice is shown to whoever decides;
 * it decides nothing by itself. A reviewer never decides, pays, writes to the student or sees another claim, and is
 * never asked about a health claim (no medical records).
 */
export const ADVICE = { approve: "Approve", decline: "Decline", unsure: "Not sure" } as const;
export type Advice = keyof typeof ADVICE;
/** The lengths the database also checks. */
export const REVIEW_TEXT = { questionMin: 3, questionMax: 500, noteMin: 3, noteMax: 1000 } as const;
/** A reviewer can be asked while the claim still waits for a decision. */
/** A reviewer is asked, and reads the claim, only while it waits for a decision. */
export const ASKABLE: readonly ClaimStatus[] = AWAITING_DECISION;

export class ReviewerError extends DomainError {
  constructor(code: "invalid" | "not_found" | "not_allowed", message: string) {
    super(code, message, code === "not_found" ? 404 : code === "not_allowed" ? 409 : 400);
  }
}

const words = (s: string, what: string, min: number, max: number): string => {
  const t = s.trim();
  if (t.length < min || t.length > max) throw new ReviewerError("invalid", `Write ${what} (${min} to ${max} characters)`);
  return t;
};
const hasRole = async (db: Db, personId: string, role: string): Promise<boolean> =>
  (await db.query("SELECT 1 FROM users WHERE person_id = $1 AND role = $2 AND status = 'active'", [personId, role])).rows.length > 0;
const nameOf = async (db: Db, personId: string, keys: Keys): Promise<string> =>
  (await getFields(db, personId, ["name"], keys).catch(() => ({ name: null }))).name ?? "?";

/** The open ask this reviewer has on this claim, if any: what lets them open it. */
export async function openAskFor(db: Db, claimId: string, reviewerPersonId: string): Promise<{ id: string; question: string } | null> {
  if (!(await hasRole(db, reviewerPersonId, "reviewer"))) return null;
  // Only while the claim still waits for a decision: once it is decided, the reviewer no longer reads it.
  return (await db.query<{ id: string; question: string }>(
    `SELECT r.id, r.question FROM claim_reviews r JOIN claims c ON c.id = r.claim_id
      WHERE r.claim_id = $1 AND r.reviewer_person_id = $2 AND r.advised_at IS NULL AND r.withdrawn_at IS NULL AND c.status = ANY($3::text[])`,
    [claimId, reviewerPersonId, ASKABLE])).rows[0] ?? null;
}

/** A sponsor asks a reviewer to advise on a claim. Returns the ask's id. */
export async function askReviewer(pool: Pool, p: { claimId: string; sponsorPersonId: string; reviewerPersonId: string; question: string }, now = new Date(), keys: Keys = getKeys()): Promise<string> {
  const question = words(p.question, "what you would like advice on", REVIEW_TEXT.questionMin, REVIEW_TEXT.questionMax);
  return withTransaction(pool, async (db) => {
    const c = await getClaim(db, p.claimId, { lock: true });
    if (!c) throw new ReviewerError("not_found", "Unknown claim");
    if (!(await hasRole(db, p.sponsorPersonId, "sponsor"))) throw new ReviewerError("not_allowed", "Only a sponsor asks a reviewer");
    if (!(await hasRole(db, p.reviewerPersonId, "reviewer"))) throw new ReviewerError("invalid", "Choose an active reviewer");
    if (p.reviewerPersonId === p.sponsorPersonId) throw new ReviewerError("invalid", "Ask someone other than yourself");
    if (!ASKABLE.includes(c.status)) throw new ReviewerError("not_allowed", "Advice is asked while the claim waits for a decision");
    if ((await getCategoryVersion(db, c.categoryVersionId))!.health) throw new ReviewerError("not_allowed", "A health claim is never shown to a reviewer");
    if (await openAskFor(db, c.id, p.reviewerPersonId)) throw new ReviewerError("not_allowed", "This reviewer has already been asked about this claim");
    const id = (await db.query<{ id: string }>(
      "INSERT INTO claim_reviews (claim_id, reviewer_person_id, asked_by, question, asked_at) VALUES ($1,$2,$3,$4,$5) RETURNING id",
      [c.id, p.reviewerPersonId, p.sponsorPersonId, question, now])).rows[0]!.id;
    await appendAudit(db, { actorPersonId: p.sponsorPersonId, actorRole: "sponsor", action: "review.asked", entityType: "claim", entityId: c.id, subjectPersonId: p.reviewerPersonId }, keys);
    await notify(db, { personId: p.reviewerPersonId, template: "review.asked", vars: { claim: c.ref }, dedupeKey: `review.asked:${id}` }, now);
    return id;
  });
}

/** The reviewer gives their advice, once. The sponsor who asked, and the claim's approver if it has one, are told. */
export async function giveAdvice(pool: Pool, p: { reviewId: string; reviewerPersonId: string; advice: Advice; note: string }, now = new Date(), keys: Keys = getKeys()): Promise<void> {
  if (!(p.advice in ADVICE)) throw new ReviewerError("invalid", "Choose approve, decline or not sure");
  const note = words(p.note, "your advice", REVIEW_TEXT.noteMin, REVIEW_TEXT.noteMax);
  await withTransaction(pool, async (db) => {
    const r = (await db.query<{ claim_id: string; asked_by: string; advised_at: Date | null; withdrawn_at: Date | null }>(
      "SELECT claim_id, asked_by, advised_at, withdrawn_at FROM claim_reviews WHERE id = $1 AND reviewer_person_id = $2 FOR UPDATE", [p.reviewId, p.reviewerPersonId])).rows[0];
    if (!r || !(await hasRole(db, p.reviewerPersonId, "reviewer"))) throw new ReviewerError("not_found", "Unknown request");
    if (r.advised_at || r.withdrawn_at) throw new ReviewerError("not_allowed", r.advised_at ? "You have already given your advice" : "This request was withdrawn");
    const status = (await db.query<{ status: ClaimStatus }>("SELECT status FROM claims WHERE id = $1", [r.claim_id])).rows[0]!.status;
    if (!ASKABLE.includes(status)) throw new ReviewerError("not_allowed", "The claim was decided before your advice: nothing more is needed");
    await db.query("UPDATE claim_reviews SET advice = $2, advice_note = $3, advised_at = $4 WHERE id = $1", [p.reviewId, p.advice, note, now]);
    await appendAudit(db, { actorPersonId: p.reviewerPersonId, actorRole: "reviewer", action: "review.advised", entityType: "claim", entityId: r.claim_id, reason: p.advice }, keys);
    const c = (await db.query<{ ref: string; assigned_approver_id: string | null }>("SELECT ref, assigned_approver_id FROM claims WHERE id = $1", [r.claim_id])).rows[0]!;
    const vars = { claim: c.ref, name: await nameOf(db, p.reviewerPersonId, keys), advice: ADVICE[p.advice].toLowerCase() };
    for (const to of new Set([r.asked_by, c.assigned_approver_id].filter((x): x is string => x !== null))) {
      await notify(db, { personId: to, template: "review.advised", vars, dedupeKey: `review.advised:${p.reviewId}:${to}` }, now);
    }
  });
}

/** A sponsor withdraws an ask not yet answered (the claim was decided, or the wrong person was asked). */
export async function withdrawAsk(pool: Pool, p: { reviewId: string; sponsorPersonId: string }, now = new Date(), keys: Keys = getKeys()): Promise<void> {
  await withTransaction(pool, async (db) => {
    if (!(await hasRole(db, p.sponsorPersonId, "sponsor"))) throw new ReviewerError("not_allowed", "Only a sponsor withdraws a request");
    const r = (await db.query<{ claim_id: string; advised_at: Date | null; withdrawn_at: Date | null }>("SELECT claim_id, advised_at, withdrawn_at FROM claim_reviews WHERE id = $1 FOR UPDATE", [p.reviewId])).rows[0];
    if (!r) throw new ReviewerError("not_found", "Unknown request");
    if (r.advised_at || r.withdrawn_at) throw new ReviewerError("not_allowed", r.advised_at ? "The advice was already given" : "It is already withdrawn");
    await db.query("UPDATE claim_reviews SET withdrawn_by = $2, withdrawn_at = $3 WHERE id = $1", [p.reviewId, p.sponsorPersonId, now]);
    await appendAudit(db, { actorPersonId: p.sponsorPersonId, actorRole: "sponsor", action: "review.withdrawn", entityType: "claim", entityId: r.claim_id }, keys);
  });
}

export interface ClaimReview {
  id: string; claimId: string; ref: string; reviewerPersonId: string; reviewerName: string; question: string; askedAt: Date;
  advice: Advice | null; adviceNote: string | null; advisedAt: Date | null; withdrawnAt: Date | null;
}
interface ReviewRow { id: string; claim_id: string; ref: string; reviewer_person_id: string; question: string; asked_at: Date; advice: Advice | null; advice_note: string | null; advised_at: Date | null; withdrawn_at: Date | null }
const SELECT = "SELECT r.id, r.claim_id, c.ref, r.reviewer_person_id, r.question, r.asked_at, r.advice, r.advice_note, r.advised_at, r.withdrawn_at FROM claim_reviews r JOIN claims c ON c.id = r.claim_id";
async function toReviews(db: Db, rows: ReviewRow[], keys: Keys): Promise<ClaimReview[]> {
  const out: ClaimReview[] = [];
  for (const r of rows) {
    out.push({ id: r.id, claimId: r.claim_id, ref: r.ref, reviewerPersonId: r.reviewer_person_id, reviewerName: await nameOf(db, r.reviewer_person_id, keys), question: r.question, askedAt: r.asked_at, advice: r.advice, adviceNote: r.advice_note, advisedAt: r.advised_at, withdrawnAt: r.withdrawn_at });
  }
  return out;
}

/** Every ask on a claim, oldest first: what the deciders see. */
export const reviewsOfClaim = async (db: Db, claimId: string, keys: Keys = getKeys()): Promise<ClaimReview[]> =>
  toReviews(db, (await db.query<ReviewRow>(`${SELECT} WHERE r.claim_id = $1 ORDER BY r.asked_at`, [claimId])).rows, keys);

/** A reviewer's own asks: open ones first, then the last answered. */
export const asksOfReviewer = async (db: Db, reviewerPersonId: string, keys: Keys = getKeys()): Promise<ClaimReview[]> =>
  toReviews(db, (await db.query<ReviewRow>(
    `${SELECT} WHERE r.reviewer_person_id = $1 ORDER BY (r.advised_at IS NULL AND r.withdrawn_at IS NULL) DESC, r.asked_at DESC LIMIT 50`, [reviewerPersonId])).rows, keys);

/** Active reviewers, for the sponsor's "ask a reviewer" form. */
export async function activeReviewers(db: Db, keys: Keys = getKeys()): Promise<{ personId: string; name: string }[]> {
  const ids = (await db.query<{ person_id: string }>("SELECT person_id FROM users WHERE role = 'reviewer' AND status = 'active' ORDER BY created_at")).rows;
  return Promise.all(ids.map(async (r) => ({ personId: r.person_id, name: await nameOf(db, r.person_id, keys) })));
}

