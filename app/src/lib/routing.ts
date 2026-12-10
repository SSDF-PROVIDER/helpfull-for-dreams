import { sampledForPostCheck, selectForPostCheck } from "./post-checks";
import type { Db } from "./db-types";
import { periodWindow } from "./allowance";
import { getCategoryVersion } from "./categories";
import type { Claim } from "./claims";
import { ClaimError, getClaim, transition } from "./claims";
import { getKeys } from "./crypto";
import type { Keys } from "./crypto";
import type { ClaimType, Route, RoutingReason } from "./domain";
import { fundApprovedClaim } from "./funds";
import { rsText } from "./money";
import { notify, notifyRole } from "./notifications";
import type { FraudHit } from "./fraud";
import { tr } from "@/i18n";
import { ruleSetVersion } from "./settings";
import type { RuleValues } from "./settings";
import { isCourseCategory } from "./domain";

/**
 * Routing and auto-approval (issue #39, plan section 5). After a claim is submitted and has passed the fraud checks, this decides
 * who decides it: an automatic approval, an approver, or (for courses) a sponsor. Every decision is stored with the reasons and the
 * rule version. Picking WHICH approver is the assignment engine (Phase 3); this only says approver or sponsor.
 *
 * A claim is auto-approved only if ALL of these hold:
 *   - it is not flagged by the fraud checks, is not an emergency, and is not a course (staged, or a course category's reimbursement);
 *   - a reimbursement: the amount is at most the category's Typical AND at most the automatic limit (10,000 rupees by default), and
 *     the bill is attached; or an advance: the amount is at most the category's Min; and in both cases it does not need a second approver;
 *   - the student has fewer than the allowed number of automatic approvals this month (2 by default).
 * A month of a recurring claim (#75) at the same amount as its first month is approved automatically whatever the Typical,
 * the automatic limit and the monthly count, as long as it is not flagged, has its receipt checked and needs no second approver.
 */
export interface RouteInput {
  claimType: ClaimType; amountPaise: number;
  category: { typicalPaise: number; minPaise: number; emergency: boolean; /** a course category (it allows the staged kind) */ course: boolean };
  /** The bills on the claim: none, at least one still waiting for its virus check (quarantine), or all checked and clean. */
  bill: "none" | "pending" | "clean";
  /** The fraud checks flagged it (a match, or a flagged student). */
  flagged: boolean;
  /** Automatic approvals this student already had in the month. */
  autosThisMonth: number;
  /** A month of a recurring claim (#75) claimed at the same amount as its first month. */
  recurringSameAmount?: boolean;
}

/** The numbers routing uses, all from the rules in force (never written into the code). */
export interface RouteRules { autoApproveMaxPaise: number; autoApprovalsPerMonth: number; advanceAutoBasis: "category_min" | "off"; secondApprovalThresholdPaise: number }
export const routeRulesOf = (v: RuleValues): RouteRules => ({
  autoApproveMaxPaise: v.auto_approve_max_paise, autoApprovalsPerMonth: v.auto_approvals_per_month,
  advanceAutoBasis: v.advance_auto_approve_basis as RouteRules["advanceAutoBasis"], secondApprovalThresholdPaise: v.two_approver_threshold_paise,
});

export interface RouteDecision { route: Route; reasons: RoutingReason[]; secondApproval: boolean }

/** Whether an AMOUNT needs a second approver. The plan checks this on the approved amount, so the approval step calls it with that. */
export const needsSecondApproval = (amountPaise: number, rules: Pick<RouteRules, "secondApprovalThresholdPaise">): boolean => amountPaise > rules.secondApprovalThresholdPaise;

export function decideRoute(i: RouteInput, rules: RouteRules): RouteDecision {
  const secondApproval = needsSecondApproval(i.amountPaise, rules);
  const isCourse = i.claimType === "staged" || i.category.course;
  const person: Route = isCourse ? "sponsor" : "approver"; // courses are decided by a sponsor, everything else by an approver

  // Never automatic, whatever the amount.
  const never: RoutingReason[] = [];
  if (i.flagged) never.push("flagged");
  if (isCourse) never.push("course");
  if (i.category.emergency) never.push("emergency");
  if (never.length > 0) return { route: person, reasons: never, secondApproval };
  if (i.recurringSameAmount && i.claimType === "reimbursement" && i.bill === "clean" && !secondApproval) return { route: "auto", reasons: ["auto_recurring"], secondApproval: false };

  const reasons: RoutingReason[] = [];
  if (i.claimType === "reimbursement") {
    if (i.amountPaise > i.category.typicalPaise) reasons.push("over_typical");
    if (i.amountPaise > rules.autoApproveMaxPaise) reasons.push("over_auto_limit");
    if (i.bill === "none") reasons.push("no_documents");
    else if (i.bill === "pending") reasons.push("bill_not_checked"); // never approved on a file nobody has checked
  } else if (rules.advanceAutoBasis === "off") reasons.push("advance_auto_off");
  else if (i.amountPaise > i.category.minPaise) reasons.push("advance_over_min");
  // A claim that needs a second person is never automatic, whatever the other limits say (they are separate settings).
  if (secondApproval) reasons.push("needs_second_approval");
  if (i.autosThisMonth >= rules.autoApprovalsPerMonth) reasons.push("monthly_limit");
  if (reasons.length > 0) return { route: person, reasons, secondApproval };
  return { route: "auto", reasons: [i.claimType === "reimbursement" ? "auto_reimbursement" : "auto_advance"], secondApproval: false };
}

/** The reasons in plain words, for the approver and the sponsor (never shown to the student as a list). */
export const ROUTING_WORDS: Record<RoutingReason, string> = {
  flagged: tr("The fraud checks flagged this claim."),
  course: tr("A course claim: a sponsor decides it."),
  emergency: tr("An emergency claim: never approved automatically."),
  over_typical: tr("The amount is above the category's Typical."),
  over_auto_limit: tr("The amount is above the limit for automatic approval."),
  no_documents: tr("No bill is attached."),
  bill_not_checked: tr("The bill has not passed the virus check yet, so nobody can open it."),
  advance_over_min: tr("The advance is above the category's Min."),
  advance_auto_off: tr("Advances are not approved automatically."),
  needs_second_approval: tr("The amount needs a second approver, so it is never approved automatically."),
  monthly_limit: tr("The student already had the most automatic approvals allowed this month."),
  auto_reimbursement: tr("Approved automatically: within Typical and the automatic limit, with the bill attached."),
  auto_advance: tr("Approved automatically: an advance within the category's Min."),
  no_approver: tr("No approver could take it (limit, daily cap, conflicts or health clearance): a sponsor decides it."),
  auto_recurring: tr("Approved automatically: this month of a monthly repeat, at the same amount as the first month, with its receipt."),
};

// ---------- applying a decision ----------

/** How many claims of this student were approved automatically in the calendar month (India time) that `now` falls in. */
export async function autosThisMonth(db: Db, studentPersonId: string, now: Date, startMonth: number): Promise<number> {
  const w = periodWindow("monthly", now, startMonth)!;
  const { rows } = await db.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM claim_routing r JOIN claims c ON c.id = r.claim_id WHERE c.student_person_id = $1 AND r.route = 'auto' AND r.decided_at >= $2 AND r.decided_at < $3",
    [studentPersonId, w.from, w.to]);
  return rows[0]!.n;
}

/**
 * The state of the bills on a claim: the newest version of each bill that was not found infected. "clean" only when there is at least
 * one and every one has passed the virus check; "pending" when any is still waiting (the scanner was down); otherwise "none".
 */
export async function billState(db: Db, claimId: string): Promise<RouteInput["bill"]> {
  const { rows } = await db.query<{ scan_status: string }>(
    `SELECT DISTINCT ON (v.document_id) v.scan_status FROM document_versions v JOIN documents d ON d.id = v.document_id
      WHERE d.subject_type = 'claim' AND d.subject_id = $1 AND d.kind = 'bill' AND v.scan_status <> 'infected' ORDER BY v.document_id, v.version DESC`, [claimId]);
  if (rows.length === 0) return "none";
  return rows.some((r) => r.scan_status === "pending") ? "pending" : "clean";
}

export interface Routed { claim: Claim; decision: RouteDecision }

/**
 * Routes a claim that has just been submitted (and passed through the fraud checks), in the caller's transaction: stores the
 * decision, then either approves it automatically and hands it to the funds step, or puts it in the queue of an approver or a
 * sponsor. A flagged claim stays FLAGGED (what the approver sees first); the others become "waiting for an approver".
 */
export async function routeClaim(db: Db, claimId: string, hits: FraudHit[], now = new Date(), keys: Keys = getKeys()): Promise<Routed> {
  const claim = await getClaim(db, claimId, { lock: true });
  if (!claim) throw new ClaimError("not_found", "Unknown claim");
  if (claim.status !== "submitted" && claim.status !== "flagged") throw new ClaimError("illegal_move", "Only a submitted claim is routed");
  const rules = (await ruleSetVersion(db, claim.ruleVersion))!.values; // the rules it was submitted under
  const category = (await getCategoryVersion(db, claim.categoryVersionId))!;
  const bill = await billState(db, claim.id);
  const autos = await autosThisMonth(db, claim.studentPersonId, now, rules.academic_year_start_month);
  const decision = decideRoute({
    claimType: claim.claimType, amountPaise: claim.amountRequestedPaise!, bill,
    flagged: hits.length > 0 || claim.status === "flagged", // a claim already flagged stays flagged, whatever the caller passed in
    autosThisMonth: autos,
    recurringSameAmount: (await (await import("./recurring")).recurringSameAmount(db, claim)) === true,
    category: { typicalPaise: category.typicalPaise, minPaise: category.minPaise, emergency: category.emergency, course: isCourseCategory(category) },
  }, routeRulesOf(rules));
  await db.query(
    "INSERT INTO claim_routing (claim_id, route, reasons, second_approval, rule_version, autos_before, decided_at) VALUES ($1,$2,$3,$4,$5,$6,$7)",
    [claim.id, decision.route, decision.reasons, decision.secondApproval, claim.ruleVersion, autos, now]);

  const system = { kind: "system" } as const;
  if (decision.route === "auto") {
    await transition(db, { claimId: claim.id, to: "auto_approved", actor: system, reason: "automatic approval" }, now, keys);
    await fundApprovedClaim(db, { claimId: claim.id, actor: system }, now, keys); // sets the money aside, or queues it
    // A share of automatic approvals is checked by a person afterwards (#55), under the rules the claim was submitted under.
    if (sampledForPostCheck(claim.id, rules.post_check_sample_pct)) await selectForPostCheck(db, claim.id, now, keys);
  } else if (claim.status === "submitted") {
    await transition(db, { claimId: claim.id, to: "awaiting_approver", actor: system }, now, keys);
  }
  // The student is told it arrived (plan section 10): approved at once when automatic; a flagged claim says it needs a closer look,
  // without saying why (the checks are not explained to the student); any other says a person will decide.
  const template = decision.route === "auto" ? "claim.approved" : decision.reasons.includes("flagged") ? "claim.flagged" : "claim.submitted";
  const vars: Record<string, string> = decision.route === "auto" ? { claim: claim.ref, amount: rsText(claim.amountRequestedPaise!) } : { claim: claim.ref };
  await notify(db, { personId: claim.studentPersonId, template, vars, dedupeKey: `claim.received:${claim.id}` }, now);
  // A course claim is a sponsor's from the start: tell the sponsors it is waiting (an approver's claim that no approver can take is told by the assignment job).
  if (decision.route === "sponsor" && decision.reasons.includes("course")) await notifyRole(db, "sponsor", { template: "claim.course_waiting", vars: { claim: claim.ref }, dedupeKey: `course-waiting:${claim.id}:${now.getTime()}` }, now);
  // Given to an approver at once when one is free (round-robin, #48); if none is, the assignment job sends it to the sponsors.
  if (decision.route === "approver") await (await import("./assignment")).assignClaim(db, claim.id, now, keys, { noFallback: true });
  return { claim: (await getClaim(db, claim.id))!, decision };
}

/** The latest routing decision for a claim (what the assignment step in Phase 3 reads), or null before it was routed. */
export async function latestRouting(db: Db, claimId: string): Promise<(RouteDecision & { ruleVersion: number; autosBefore: number; decidedAt: Date }) | null> {
  const r = (await db.query<{ route: Route; reasons: RoutingReason[]; second_approval: boolean; rule_version: number; autos_before: number; decided_at: Date }>(
    "SELECT route, reasons, second_approval, rule_version, autos_before, decided_at FROM claim_routing WHERE claim_id = $1 ORDER BY id DESC LIMIT 1", [claimId])).rows[0];
  return r ? { route: r.route, reasons: r.reasons, secondApproval: r.second_approval, ruleVersion: r.rule_version, autosBefore: r.autos_before, decidedAt: r.decided_at } : null;
}

/**
 * Claims waiting for a decision by this kind of person, oldest first: waiting for an approver, or flagged, whose LATEST routing
 * says approver (or sponsor). The assignment engine (Phase 3) hands these out.
 */
export async function waitingFor(db: Db, route: "approver" | "sponsor", limit = 100): Promise<{ id: string; ref: string; status: string; flagged: boolean; submittedAt: Date }[]> {
  const { rows } = await db.query<{ id: string; ref: string; status: string; submitted_at: Date }>(
    `SELECT c.id, c.ref, c.status, c.submitted_at FROM claims c
      JOIN LATERAL (SELECT route FROM claim_routing WHERE claim_id = c.id ORDER BY id DESC LIMIT 1) r ON true
     WHERE c.status IN ('awaiting_approver', 'flagged') AND r.route = $1 ORDER BY c.submitted_at, c.ref LIMIT $2`, [route, limit]);
  return rows.map((r) => ({ id: r.id, ref: r.ref, status: r.status, flagged: r.status === "flagged", submittedAt: r.submitted_at }));
}
