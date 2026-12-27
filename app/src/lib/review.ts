import { postCheckRole } from "./post-checks";
import type { Pool } from "pg";
import { ApproverError, approvedToday, assertMayApprove, getApprover, returnStudentClaims, touchApprover } from "./approvers";
import { logView } from "./audit";
import { getCategoryVersion } from "./categories";
import { getClaim, transition } from "./claims";
import type { Claim } from "./claims";
import type { ClaimStatus } from "./claim-status";
import { getKeys } from "./crypto";
import type { Keys } from "./crypto";
import type { Db } from "./db-types";
import { DomainError } from "./domain-error";
import { documentsFor } from "./documents";
import { claimRequest } from "./claim-lists";
import type { ClaimRequest } from "./claim-lists";
import { claimFlags } from "./fraud";
import type { ClaimFlag } from "./fraud";
import { priorDeciders } from "./appeals";
import { soleHolder } from "./two-person";
import { addIstDays, istDate, istDayRange } from "./time";
import { assignClaim, firstApprover } from "./assignment";
import { fundApprovedClaim } from "./funds";
import { rsText } from "./money";
import { notify, notifyRole } from "./notifications";
import { getFields } from "./personal-data";
import type { RequestCtx } from "./request-context";
import { latestRouting, needsSecondApproval, routeRulesOf } from "./routing";
import { ruleSetVersion } from "./settings";
import { withTransaction } from "./tx";
import { isCourseClaim } from "./domain";
import { AWAITING_DECISION } from "./claim-status";
import { heldUntil } from "./review-cycles";
import type { ReviewCycle } from "./review-cycles";
import { exceptionFacts, exceptionReasons, exceptionalDecisions, recordException, requireRationale } from "./exceptions";
import type { ExceptionFacts, ExceptionalDecision } from "./exceptions";
import { openAskFor, reviewsOfClaim } from "./reviewers";
import type { ClaimReview } from "./reviewers";
import type { ClaimType } from "./domain";

/**
 * The approver's dashboard and claim review (issue #49, plan v0 sections 5 and 13.2).
 *
 * An approver sees and decides only the claims assigned to them (#48). Deciding needs a fresh authenticator check
 * (the routes ask for step-up). Approving goes through `assertMayApprove` (#46): active, in term, within the limit and
 * today's cap. An approved amount over the second-approval threshold goes to AWAITING 2ND APPROVAL (#50); anything else
 * is approved and funded at once, as an automatic approval is. Course claims are the sponsors' (#54); appeals are
 * assigned by #51 and decided here.
 *
 * Second approval and the sponsor fall-back (#50): a claim waiting for its second approval is assigned round-robin to
 * an approver other than the first (#48's engine); when none can take it, any sponsor who did not approve it first may
 * give it. A claim no approver could take is decided by a sponsor; a sponsor's approval always waits for a second
 * person (another sponsor, or an approver). The second person confirms (or rejects) the first decision; a part approved
 * then goes to the student. The same person never gives both approvals.
 */
export class ReviewError extends DomainError {
  declare code: "not_found" | "not_yours" | "not_waiting" | "invalid" | "same_person";
  constructor(code: ReviewError["code"], message: string, status = 400) { super(code, message, status); }
}

/** Statuses in which an approver decides a claim. */
export const DECIDABLE: readonly ClaimStatus[] = ["awaiting_approver", "flagged", "appealed"];

/** The fixed list of reasons for a rejection (a written explanation is always added). */
export const REJECT_REASONS = {
  not_covered: "Not covered by this category",
  documents: "Documents missing, unclear or not matching",
  amount_not_supported: "The amount is not supported by the documents",
  already_claimed: "Already claimed or paid",
  over_allowance: "More than what is left of the allowance",
  other: "Other",
} as const;
export type RejectReason = keyof typeof REJECT_REASONS;

export type Decision =
  | { kind: "approve" }
  | { kind: "approve_part"; amountPaise: number; note: string }
  | { kind: "reject"; reason: RejectReason; note: string }
  | { kind: "ask_info"; question: string }
  | { kind: "conflict"; note: string }
  /** Decide later (requirements v1.1, FR-06): back in the queue at the start of `until` (India date, YYYY-MM-DD). */
  | { kind: "defer"; until: string; note: string };

/** FR-14: the decider marks a decision exceptional, or explains one the rules make exceptional. */
export interface ExceptionInput { marked?: boolean; rationale?: string }

/** How far ahead a decision may be deferred. */
export const DEFER_MAX_DAYS = 90;

export interface Dashboard {
  emergency: number; queue: number; secondApprovals: number; bills: number; appeals: number;
  approvedTodayPaise: number; dailyCapPaise: number; limitPaise: number; status: string;
  items: { id: string; ref: string; status: ClaimStatus; emergency: boolean; health: boolean; amountPaise: number | null; categoryName: string; dueAt: Date | null }[];
}

/** What the approver's dashboard shows: their own assigned claims, Emergencies first, then by when they are due. */
export async function approverDashboard(db: Db, personId: string, now = new Date()): Promise<Dashboard> {
  const a = await getApprover(db, personId);
  if (!a) throw new ApproverError("not_approver", "You are not an approver");
  const { rows } = await db.query<{ id: string; ref: string; status: ClaimStatus; emergency: boolean; health: boolean; amount: string | null; name: string; due_at: Date | null }>(
    `SELECT c.id, c.ref, c.status, v.emergency, v.health, COALESCE(c.amount_approved_paise, c.amount_requested_paise) AS amount, v.name, x.due_at
       FROM claims c JOIN category_versions v ON v.id = c.category_version_id
       LEFT JOIN claim_assignments x ON x.claim_id = c.id AND x.ended_at IS NULL
      WHERE c.assigned_approver_id = $1
      ORDER BY v.emergency DESC, x.due_at NULLS LAST, c.ref`, [personId],
  );
  const items = rows.map((r) => ({ id: r.id, ref: r.ref, status: r.status, emergency: r.emergency, health: r.health, amountPaise: r.amount === null ? null : Number(r.amount), categoryName: r.name, dueAt: r.due_at }));
  const count = (f: (i: (typeof items)[number]) => boolean) => items.filter(f).length;
  return {
    emergency: count((i) => i.emergency && DECIDABLE.includes(i.status)),
    queue: count((i) => i.status === "awaiting_approver" || i.status === "flagged"),
    secondApprovals: count((i) => i.status === "awaiting_second_approval"),
    bills: count((i) => i.status === "bill_submitted"),
    appeals: count((i) => i.status === "appealed"),
    approvedTodayPaise: await approvedToday(db, personId, now),
    dailyCapPaise: a.dailyCapPaise, limitPaise: a.limitPaise, status: a.status,
    items,
  };
}

export interface ReviewView {
  claim: Claim; emergency: boolean; health: boolean; categoryName: string; categoryMaxPaise: number; typicalPaise: number;
  student: { personId: string; name: string | null; studentId: string | null; bankLast4: string | null; flagged: boolean };
  flags: ClaimFlag[];
  details: ClaimRequest;
  documents: { documentId: string; versionId: string; kind: string; version: number; scanStatus: string }[];
  allowanceLeftPaise: number;
  /** What makes a decision on it exceptional (FR-14), and the exceptional decisions already made on it. */
  exceptionFacts: ExceptionFacts;
  exceptions: ExceptionalDecision[];
  reviews: ClaimReview[];
  /** For a reviewer: the question the sponsor put to them, and its id to answer. */
  ask: { id: string; question: string } | null;
  pastClaims: { ref: string; categoryName: string; amountPaise: number | null; status: ClaimStatus; submittedAt: Date | null }[];
  openBills: { ref: string; status: ClaimStatus; dueAt: Date | null; overdue: boolean }[];
  dueAt: Date | null;
  /** A course claim (#54): paid in two parts, or a course category's reimbursement. The terms are those of the rules the claim was submitted under. */
  course: { staged: boolean; firstPartPct: number; endDate: string | null; secondApprovalOverPaise: number } | null;
}

export type DeciderRole = "approver" | "sponsor";
/** Who may OPEN a claim: a decider, or a reviewer asked to advise on it (who reads it and decides nothing). */
export type ViewerRole = DeciderRole | "reviewer";
export interface Decider { personId: string; roles: readonly string[] }

/**
 * In what role this person may review and decide the claim, or null (it is not theirs: "not found", never revealed).
 * An approver: a claim assigned to them (a health claim only if health-cleared); a course claim is never theirs to DECIDE, even if one
 * were ever assigned, but the bill of a course category's advance is checked by an approver like any other (the one status that reaches
 * them). A sponsor: a claim routed to the sponsors (a course claim, or one no approver could take), or a second approval
 * no approver holds that they did not give first.
 */
export async function accessOf(db: Db, c: Claim, who: Decider): Promise<DeciderRole | null> {
  // Whoever may do the claim's open post-check (#55) sees it too; nothing on it is decidable, so that is all they can do.
  const check = await postCheckRole(db, c.id, who);
  if (check) return check;
  const category = (await getCategoryVersion(db, c.categoryVersionId))!;
  const assignee = (await db.query<{ a: string | null }>("SELECT assigned_approver_id AS a FROM claims WHERE id = $1", [c.id])).rows[0]!.a;
  if (who.roles.includes("approver") && assignee === who.personId && (c.status === "bill_submitted" || !isCourseClaim(c, category))) {
    return !category.health || (await getApprover(db, who.personId))?.healthCleared ? "approver" : null;
  }
  if (!who.roles.includes("sponsor")) return null;
  if ((await db.query("SELECT 1 FROM users WHERE person_id = $1 AND role = 'sponsor' AND status = 'active'", [who.personId])).rows.length === 0) return null;
  // One-owner mode: the only sponsor gives a second approval or decides an appeal even after deciding before.
  const alone = async () => soleHolder(db, who.personId, ["sponsor"]);
  if (c.status === "awaiting_second_approval") return assignee === null && ((await firstApprover(db, c.id)) !== who.personId || (await alone())) ? "sponsor" : null;
  // An appeal no approver holds: a sponsor who made no earlier decision on the claim (#51).
  if (c.status === "appealed") return assignee === null && (!(await priorDeciders(db, c.id)).includes(who.personId) || (await alone())) ? "sponsor" : null;
  if (DECIDABLE.includes(c.status) && assignee === null && (await latestRouting(db, c.id))?.route === "sponsor") return "sponsor";
  // A staged course's completion proof is verified by a sponsor (#74): they open the claim to see the proof.
  if (c.status === "proof_submitted" && c.claimType === "staged") return "sponsor";
  return null;
}

/**
 * In what role this person may open (read) the claim: as a decider (`accessOf`), or as a reviewer with an open ask on it
 * (reviewers.ts). Deciding still goes through `accessOf` alone, so a reviewer can never decide.
 */
export async function viewAccessOf(db: Db, c: Claim, who: Decider): Promise<ViewerRole | null> {
  const as = await accessOf(db, c, who);
  if (as) return as;
  return who.roles.includes("reviewer") && (await openAskFor(db, c.id, who.personId)) ? "reviewer" : null;
}

/** Staged courses whose completion proof waits for a sponsor's review, oldest first (#74). */
export async function proofsToReview(db: Db): Promise<{ id: string; ref: string; categoryName: string; amountPaise: number | null; since: Date }[]> {
  const { rows } = await db.query<{ id: string; ref: string; name: string; amount: string | null; status_changed_at: Date }>(
    `SELECT c.id, c.ref, v.name, COALESCE(c.amount_approved_paise, c.amount_requested_paise) AS amount, c.status_changed_at
       FROM claims c JOIN category_versions v ON v.id = c.category_version_id
      WHERE c.status = 'proof_submitted' AND c.claim_type = 'staged' ORDER BY c.status_changed_at`,
  );
  return rows.map((r) => ({ id: r.id, ref: r.ref, categoryName: r.name, amountPaise: r.amount === null ? null : Number(r.amount), since: r.status_changed_at }));
}

/** What waits for the sponsors (#50, #54): course claims, claims no approver could take, and second approvals no approver holds. */
export async function sponsorQueue(db: Db, sponsorPersonId: string): Promise<{ id: string; ref: string; status: ClaimStatus; emergency: boolean; amountPaise: number | null; categoryName: string; submittedAt: Date | null; course: boolean }[]> {
  const { rows } = await db.query<{ id: string; ref: string; status: ClaimStatus; emergency: boolean; amount: string | null; name: string; submitted_at: Date | null; claim_types: string[]; claim_type: string }>(
    `SELECT c.id, c.ref, c.status, v.emergency, COALESCE(c.amount_approved_paise, c.amount_requested_paise) AS amount, v.name, c.submitted_at, v.claim_types, c.claim_type
       FROM claims c JOIN category_versions v ON v.id = c.category_version_id
      WHERE c.assigned_approver_id IS NULL
        AND ((c.status = ANY($1) AND c.status <> 'appealed' AND (SELECT route FROM claim_routing r WHERE r.claim_id = c.id ORDER BY r.id DESC LIMIT 1) = 'sponsor')
          OR (c.status = 'appealed' AND (sole_holder($2, ARRAY['sponsor']::user_role[]) OR NOT EXISTS (SELECT 1 FROM claim_events e WHERE e.claim_id = c.id AND e.kind = 'status' AND e.actor_person_id = $2 AND e.actor_role IN ('approver', 'sponsor'))))
          OR (c.status = 'awaiting_second_approval' AND (sole_holder($2, ARRAY['sponsor']::user_role[]) OR (SELECT e.actor_person_id FROM claim_events e WHERE e.claim_id = c.id AND e.kind = 'status' AND e.to_status = 'awaiting_second_approval' ORDER BY e.id DESC LIMIT 1) IS DISTINCT FROM $2)))
      ORDER BY v.emergency DESC, c.submitted_at, c.ref LIMIT 200`, [DECIDABLE, sponsorPersonId],
  );
  return rows.map((r) => ({ id: r.id, ref: r.ref, status: r.status, emergency: r.emergency, amountPaise: r.amount === null ? null : Number(r.amount), categoryName: r.name, submittedAt: r.submitted_at, course: isCourseClaim({ claimType: r.claim_type as ClaimType }, { claimTypes: r.claim_types as ClaimType[] }) }));
}

export interface WithApprover { id: string; ref: string; status: ClaimStatus; emergency: boolean; amountPaise: number | null; categoryName: string; submittedAt: Date | null; approverName: string | null; heldUntil: string | null }

/**
 * For the sponsors, read only: every claim waiting for an approver's decision (assigned to one, or waiting for one or
 * for its category's review day), so they see the whole queue and not only their own. Never decided from here.
 */
export async function withApprovers(db: Db, now = new Date(), keys: Keys = getKeys()): Promise<WithApprover[]> {
  const { rows } = await db.query<{ id: string; ref: string; status: ClaimStatus; emergency: boolean; amount: string | null; name: string; submitted_at: Date | null; approver: string | null; review_cycle: ReviewCycle | null; review_day: number | null }>(
    `SELECT c.id, c.ref, c.status, v.emergency, COALESCE(c.amount_approved_paise, c.amount_requested_paise) AS amount, v.name, c.submitted_at,
            c.assigned_approver_id AS approver, v.review_cycle, v.review_day
       FROM claims c JOIN category_versions v ON v.id = c.category_version_id
      WHERE c.status = ANY($1)
        AND (c.assigned_approver_id IS NOT NULL
          OR (c.status <> 'appealed' AND c.status <> 'awaiting_second_approval' AND (SELECT route FROM claim_routing r WHERE r.claim_id = c.id ORDER BY r.id DESC LIMIT 1) = 'approver'))
      ORDER BY v.emergency DESC, c.submitted_at, c.ref LIMIT 200`, [AWAITING_DECISION]);
  const names = new Map<string, string | null>();
  for (const id of new Set(rows.map((r) => r.approver).filter((x): x is string => x !== null))) {
    names.set(id, (await getFields(db, id, ["name"], keys).catch(() => ({ name: null }))).name);
  }
  return rows.map((r) => ({
    id: r.id, ref: r.ref, status: r.status, emergency: r.emergency, amountPaise: r.amount === null ? null : Number(r.amount), categoryName: r.name, submittedAt: r.submitted_at,
    approverName: r.approver ? names.get(r.approver) ?? null : null,
    heldUntil: r.approver || !r.submitted_at ? null : heldUntil({ emergency: r.emergency, reviewCycle: r.review_cycle, reviewDay: r.review_day }, r.submitted_at, now),
  }));
}

/** What a sponsor needs to know about a course claim, from the rules it was submitted under (nothing is loaded for any other claim). */
async function courseTerms(db: Db, c: Claim, category: { claimTypes: readonly ClaimType[] }, endDate: string | null): Promise<ReviewView["course"]> {
  if (!isCourseClaim(c, category)) return null;
  const rules = (await ruleSetVersion(db, c.ruleVersion))!.values;
  return { staged: c.claimType === "staged", firstPartPct: rules.course_first_part_pct, endDate, secondApprovalOverPaise: routeRulesOf(rules).secondApprovalThresholdPaise };
}

/** The claim as the person deciding it reviews it (see `accessOf`); the opening is logged. */
export async function reviewClaim(pool: Pool, p: { claimId: string } & Decider, now = new Date(), ctx: RequestCtx = {}, keys: Keys = getKeys()): Promise<ReviewView & { as: ViewerRole }> {
  return withTransaction(pool, async (db) => {
    const c = await getClaim(db, p.claimId);
    const as = c ? await viewAccessOf(db, c, p) : null;
    if (!c || !as) throw new ReviewError("not_found", "This claim is not in your queue", 404); // never reveal a claim that is not theirs
    const category = (await getCategoryVersion(db, c.categoryVersionId))!;

    const f = await getFields(db, c.studentPersonId, ["name", "student_id"], keys).catch(() => ({ name: null, student_id: null }));
    const bank = (await db.query<{ account_last4: string }>(
      "SELECT account_last4 FROM bank_account_versions WHERE student_person_id = $1 AND status = 'verified' ORDER BY version DESC LIMIT 1", [c.studentPersonId])).rows[0];
    const flaggedStudent = (await db.query("SELECT 1 FROM student_flags WHERE person_id = $1 LIMIT 1", [c.studentPersonId])).rows.length > 0;
    const d = await claimRequest(db, c.id);
    const docs = (await documentsFor(db, "claim", c.id)).map((x) => ({ documentId: x.documentId, versionId: x.id, kind: x.kind, version: x.version, scanStatus: x.scanStatus }));
    const facts = await exceptionFacts(db, c, now);
    const past = (await db.query<{ ref: string; name: string; amount: string | null; status: ClaimStatus; submitted_at: Date | null }>(
      `SELECT c.ref, v.name, COALESCE(c.amount_approved_paise, c.amount_requested_paise) AS amount, c.status, c.submitted_at
         FROM claims c JOIN category_versions v ON v.id = c.category_version_id
        WHERE c.student_person_id = $1 AND c.id <> $2 AND c.submitted_at IS NOT NULL ORDER BY c.submitted_at DESC LIMIT 10`, [c.studentPersonId, c.id])).rows;
    // Advances whose bill is still open; an overdue one stands out (an Emergency is never blocked by it, but the approver sees it).
    const bills = (await db.query<{ ref: string; status: ClaimStatus; bill_due_at: Date | null }>(
      `SELECT ref, status, bill_due_at FROM claims WHERE student_person_id = $1 AND claim_type = 'advance' AND status IN ('paid', 'bill_overdue', 'bill_submitted')
        ORDER BY bill_due_at NULLS LAST`, [c.studentPersonId])).rows;
    const due = (await db.query<{ due_at: Date }>("SELECT due_at FROM claim_assignments WHERE claim_id = $1 AND ended_at IS NULL", [c.id])).rows[0]?.due_at ?? null;

    await logView(db, { actorPersonId: p.personId, actorRole: as, entityType: "student", entityId: c.studentPersonId, subjectPersonId: c.studentPersonId, ...(ctx.requestId ? { requestId: ctx.requestId } : {}), ...(ctx.ip ? { ip: ctx.ip } : {}) }, keys);
    if (as === "approver") await touchApprover(db, p.personId, now);
    return {
      as, claim: c, emergency: category.emergency, health: category.health, categoryName: category.name, categoryMaxPaise: category.maxPaise, typicalPaise: category.typicalPaise,
      // A reviewer advises on the need, not the payment: no bank details.
      student: { personId: c.studentPersonId, name: f.name, studentId: f.student_id, bankLast4: as === "reviewer" ? null : bank?.account_last4 ?? null, flagged: flaggedStudent },
      flags: await claimFlags(db, c.id),
      details: d,
      documents: docs,
      allowanceLeftPaise: facts.allowanceLeftPaise,
      exceptionFacts: facts,
      exceptions: await exceptionalDecisions(db, { claimId: c.id }),
      // Advice from reviewers, for the deciders; a reviewer sees only the question put to them.
      reviews: as === "reviewer" ? [] : await reviewsOfClaim(db, c.id, keys),
      ask: as === "reviewer" ? await openAskFor(db, c.id, p.personId) : null,
      pastClaims: past.map((r) => ({ ref: r.ref, categoryName: r.name, amountPaise: r.amount === null ? null : Number(r.amount), status: r.status, submittedAt: r.submitted_at })),
      openBills: bills.map((b) => ({ ref: b.ref, status: b.status, dueAt: b.bill_due_at, overdue: b.status === "bill_overdue" || (b.status === "paid" && b.bill_due_at !== null && b.bill_due_at <= now) })),
      dueAt: due,
      course: await courseTerms(db, c, category, d.courseEndDate),
    };
  });
}

const text = (s: string | undefined, what: string, min = 3, max = 1000): string => {
  const t = (s ?? "").trim();
  if (t.length < min || t.length > max) throw new ReviewError("invalid", `Write ${what} (${min} to ${max} characters)`);
  return t;
};


export type Decided = { status: ClaimStatus; amountApprovedPaise: number | null; funded?: "ready_to_pay" | "waiting_for_funds" };

/**
 * The student accepts the part of their claim that was approved: it is approved for that amount and funded at once (or
 * queued for funds), like any approval. Not replying in time cancels it (the timer); cancelling is their other choice.
 */
export async function acceptPartial(pool: Pool, p: { claimId: string; studentPersonId: string }, now = new Date(), keys: Keys = getKeys()): Promise<Decided> {
  return withTransaction(pool, async (db) => {
    const c = await getClaim(db, p.claimId, { lock: true });
    if (!c || c.studentPersonId !== p.studentPersonId) throw new ReviewError("not_found", "Unknown claim", 404);
    if (c.status !== "partly_approved") throw new ReviewError("not_waiting", "This claim is not waiting for your reply", 409);
    const actor = { kind: "student" as const, personId: p.studentPersonId };
    await transition(db, { claimId: c.id, to: "approved", actor, reason: "accepted the part approved" }, now, keys);
    const funded = await fundApprovedClaim(db, { claimId: c.id, actor }, now, keys);
    return { status: "approved", amountApprovedPaise: c.amountApprovedPaise, funded };
  });
}

/**
 * A decision on a claim, by its approver or a sponsor (see `accessOf`). Approving checks an approver's limit and
 * today's cap. Above the second-approval threshold, or whenever a sponsor approves, the claim waits for a second person;
 * the second person confirms or rejects (and never is the first). A conflict of interest is an approver's: it is
 * recorded against the student and the claim goes back to round-robin.
 */
export async function decideClaim(pool: Pool, p: { claimId: string; decision: Decision; exception?: ExceptionInput } & Decider, now = new Date(), keys: Keys = getKeys()): Promise<Decided> {
  const d = p.decision;
  // The inputs are checked before anything is locked.
  const note = d.kind === "approve" ? null : d.kind === "ask_info" ? text(d.question, "your question") : d.kind === "reject" ? text(d.note, "why it is rejected") : text(d.note, d.kind === "conflict" ? "what the conflict is" : d.kind === "defer" ? "why it is deferred" : "why only part is approved");
  if (d.kind === "reject" && !(d.reason in REJECT_REASONS)) throw new ReviewError("invalid", "Choose a reason from the list");
  if (d.kind === "approve_part" && (!Number.isSafeInteger(d.amountPaise) || d.amountPaise <= 0)) throw new ReviewError("invalid", "Enter the amount to approve");

  return withTransaction(pool, async (db) => {
    const c = await getClaim(db, p.claimId, { lock: true });
    const as = c ? await accessOf(db, c, p) : null;
    if (!c || !as) throw new ReviewError("not_found", "This claim is not in your queue", 404);
    const second = c.status === "awaiting_second_approval";
    if (!second && !DECIDABLE.includes(c.status)) throw new ReviewError("not_waiting", "This claim is not waiting for a decision", 409);
    // An appeal is never decided by someone who decided the claim before, however it reached them (#51).
    if (c.status === "appealed" && (await priorDeciders(db, c.id)).includes(p.personId) && !(as === "sponsor" && (await soleHolder(db, p.personId, ["sponsor"])))) throw new ReviewError("same_person", "You decided this claim before; its appeal is decided by someone else", 403);
    if (as === "approver") {
      const a = await getApprover(db, p.personId, { lock: true });
      if (!a) throw new ApproverError("not_approver", "You are not an approver");
      if (a.status !== "active") throw new ApproverError("not_active", a.status === "paused" ? "You are paused: ask a sponsor to resume you" : "You are no longer an approver");
      await touchApprover(db, p.personId, now);
    }
    const actor = { kind: "staff" as const, personId: p.personId, role: as };
    const requested = c.amountRequestedPaise!;
    const vars = { claim: c.ref };
    const tell = async (template: "claim.approved" | "claim.partly_approved" | "claim.rejected" | "claim.info_requested" | "claim.deferred", extra: Record<string, string>) =>
      notify(db, { personId: c.studentPersonId, template, vars: { ...vars, ...extra }, dedupeKey: `${template}:${c.id}:${now.getTime()}` }, now);
    /** Approved in full: funded at once (or queued for funds). */
    const approveInFull = async (amount: number): Promise<Decided> => {
      await transition(db, { claimId: c.id, to: "approved", actor }, now, keys);
      const funded = await fundApprovedClaim(db, { claimId: c.id, actor }, now, keys);
      await tell("claim.approved", { amount: rsText(amount) });
      return { status: "approved", amountApprovedPaise: amount, funded };
    };
    const reject = async (): Promise<Decided> => {
      // A rejection is exceptional only when the decider marks it so.
      const reasons = exceptionReasons(await exceptionFacts(db, c, now), null, p.exception?.marked === true);
      const rationale = requireRationale(reasons, p.exception?.rationale);
      const reason = `${REJECT_REASONS[(d as { reason: RejectReason }).reason]}: ${note}`;
      await transition(db, { claimId: c.id, to: "rejected", actor, reason }, now, keys);
      if (rationale) await recordException(db, { claimId: c.id, toStatus: "rejected", amountPaise: null, reasons, rationale, decidedBy: p.personId, decidedAs: as, now });
      await tell("claim.rejected", { reason });
      return { status: "rejected", amountApprovedPaise: null };
    };

    if (d.kind === "conflict") {
      if (as !== "approver") throw new ReviewError("invalid", "A conflict of interest is declared by an approver; a sponsor with one leaves the claim to another sponsor");
      await db.query("INSERT INTO approver_conflicts (approver_person_id, student_person_id, reason, added_by, added_at) VALUES ($1,$2,$3,$1,$4) ON CONFLICT DO NOTHING",
        [p.personId, c.studentPersonId, note, now]);
      await returnStudentClaims(db, p.personId, c.studentPersonId, "returned to round-robin: the approver declared a conflict of interest", now);
      return { status: c.status, amountApprovedPaise: c.amountApprovedPaise };
    }

    if (second) {
      // The second person confirms or rejects what the first approved; they never change it.
      if (d.kind !== "approve" && d.kind !== "reject") throw new ReviewError("invalid", "A second approval confirms or rejects the first decision");
      if ((await firstApprover(db, c.id)) === p.personId && !(as === "sponsor" && (await soleHolder(db, p.personId, ["sponsor"])))) throw new ReviewError("same_person", "You gave the first approval; a different person gives the second", 403);
      if (d.kind === "reject") return reject();
      const amount = c.amountApprovedPaise!;
      if (as === "approver") await assertMayApprove(db, p.personId, amount, now);
      if (amount >= requested) return approveInFull(amount);
      const why = (await db.query<{ reason: string | null }>("SELECT reason FROM claim_events WHERE claim_id = $1 AND kind = 'status' AND to_status = 'awaiting_second_approval' ORDER BY id DESC LIMIT 1", [c.id])).rows[0]?.reason ?? "";
      await transition(db, { claimId: c.id, to: "partly_approved", actor, reason: why || null }, now, keys);
      await tell("claim.partly_approved", { amount: rsText(amount), asked: rsText(requested), reason: why });
      return { status: "partly_approved", amountApprovedPaise: amount };
    }

    // A flagged claim is opened for decision first (the flags stay on it).
    if (c.status === "flagged") await transition(db, { claimId: c.id, to: "awaiting_approver", actor: { kind: "system" }, reason: `opened by the ${as}` }, now, keys);
    if (d.kind === "ask_info") {
      if (c.status === "appealed") throw new ReviewError("not_waiting", "An appeal is decided as it stands: approve, approve part or reject it", 409);
      await transition(db, { claimId: c.id, to: "info_requested", actor, reason: note }, now, keys);
      await tell("claim.info_requested", { question: note! });
      return { status: "info_requested", amountApprovedPaise: null };
    }
    if (d.kind === "reject") return reject();
    if (d.kind === "defer") {
      if (c.status === "appealed") throw new ReviewError("not_waiting", "An appeal is decided as it stands: approve, approve part or reject it", 409);
      const day = istDayRange(d.until);
      if (!day || d.until <= istDate(now) || day.from > addIstDays(now, DEFER_MAX_DAYS)) throw new ReviewError("invalid", `Choose a date after today and at most ${DEFER_MAX_DAYS} days ahead`);
      await transition(db, { claimId: c.id, to: "deferred", actor, reason: `until ${d.until}: ${note}`, timer: { dueAt: day.from, to: "awaiting_approver" } }, now, keys);
      await tell("claim.deferred", { date: d.until, reason: note! });
      return { status: "deferred", amountApprovedPaise: null };
    }

    const amount = d.kind === "approve" ? requested : d.amountPaise;
    if (d.kind === "approve_part" && amount >= requested) throw new ReviewError("invalid", "A part approval is less than the amount asked for; to approve all of it, approve");
    if (as === "approver") await assertMayApprove(db, p.personId, amount, now);
    // FR-14: past the usual rules (flagged, over the allowance, the whole cost) or marked so, it needs the decider's rationale.
    const facts = await exceptionFacts(db, c, now);
    const reasons = exceptionReasons(facts, amount, p.exception?.marked === true);
    const rationale = requireRationale(reasons, p.exception?.rationale, facts);
    const recorded = async (r: Decided): Promise<Decided> => {
      if (rationale) await recordException(db, { claimId: c.id, toStatus: r.status, amountPaise: amount, reasons, rationale, decidedBy: p.personId, decidedAs: as, now });
      return r;
    };
    await db.query("UPDATE claims SET amount_approved_paise = $2 WHERE id = $1", [c.id, amount]);
    const rules = routeRulesOf((await ruleSetVersion(db, c.ruleVersion))!.values);
    // A course claim is a sponsor's to decide: they stand in for no one, so a second sponsor is needed only over the threshold (#54).
    const course = isCourseClaim(c, (await getCategoryVersion(db, c.categoryVersionId))!);
    // Over the threshold (on the approved amount), or a sponsor standing in for an approver: a second person must agree.
    if ((as === "sponsor" && !course) || needsSecondApproval(amount, rules)) {
      await transition(db, { claimId: c.id, to: "awaiting_second_approval", actor, reason: note }, now, keys);
      // To another approver at once if one is free (the job tells the sponsors if not); a course claim's second approval is another sponsor's, never an approver's.
      if (!course) await assignClaim(db, c.id, now, keys, { noFallback: true });
      else await notifyRole(db, "sponsor", { template: "claim.course_second", vars: { claim: c.ref }, dedupeKey: `course-second:${c.id}:${now.getTime()}`, except: [p.personId] }, now);
      return recorded({ status: "awaiting_second_approval", amountApprovedPaise: amount });
    }
    if (d.kind === "approve_part") {
      // The student accepts (or cancels) within the reply time; the claim's timer handles no reply.
      await transition(db, { claimId: c.id, to: "partly_approved", actor, reason: note }, now, keys);
      await tell("claim.partly_approved", { amount: rsText(amount), asked: rsText(requested), reason: note! });
      return recorded({ status: "partly_approved", amountApprovedPaise: amount });
    }
    return recorded(await approveInFull(amount));
  });
}
