import type { Pool } from "pg";
import { ApproverError, approvedToday, assertMayApprove, getApprover, returnStudentClaims, touchApprover } from "./approvers";
import { logView } from "./audit";
import { allowanceFor } from "./allowance";
import { getCategoryVersion } from "./categories";
import { getClaim, transition } from "./claims";
import type { Claim } from "./claims";
import type { ClaimStatus } from "./claim-status";
import { getKeys } from "./crypto";
import type { Keys } from "./crypto";
import type { Db } from "./db-types";
import { DomainError } from "./domain-error";
import { documentsFor } from "./documents";
import { claimFlags } from "./fraud";
import type { ClaimFlag } from "./fraud";
import { fundApprovedClaim } from "./funds";
import { rupeesText } from "./money";
import { notify } from "./notifications";
import { getFields } from "./personal-data";
import type { RequestCtx } from "./request-context";
import { needsSecondApproval, routeRulesOf } from "./routing";
import { ruleSetVersion } from "./settings";
import { withTransaction } from "./tx";

/**
 * The approver's dashboard and claim review (issue #49, plan v0 sections 5 and 13.2).
 *
 * An approver sees and decides only the claims assigned to them (#48). Deciding needs a fresh authenticator check
 * (the routes ask for step-up). Approving goes through `assertMayApprove` (#46): active, in term, within the limit and
 * today's cap. An approved amount over the second-approval threshold goes to AWAITING 2ND APPROVAL (#50); anything else
 * is approved and funded at once, as an automatic approval is. Course claims are the sponsors' (#54); the sponsor
 * fall-back is #50; appeals are assigned by #51 and decided here.
 */
export class ReviewError extends DomainError {
  declare code: "not_found" | "not_yours" | "not_waiting" | "invalid";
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
  | { kind: "conflict"; note: string };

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
  details: { purpose: string; billNumber: string; vendor: string; billDate: string | null; emergencyKind: string | null; items: { description: string; amountPaise: number }[] };
  documents: { documentId: string; versionId: string; kind: string; version: number; scanStatus: string }[];
  allowanceLeftPaise: number;
  pastClaims: { ref: string; categoryName: string; amountPaise: number | null; status: ClaimStatus; submittedAt: Date | null }[];
  openBills: { ref: string; status: ClaimStatus; dueAt: Date | null; overdue: boolean }[];
  dueAt: Date | null;
}

/** The claim as its approver reviews it. Only the approver it is assigned to may open it; the opening is logged. */
export async function reviewClaim(pool: Pool, p: { claimId: string; approverPersonId: string }, now = new Date(), ctx: RequestCtx = {}, keys: Keys = getKeys()): Promise<ReviewView> {
  return withTransaction(pool, async (db) => {
    const c = await getClaim(db, p.claimId);
    const assigned = c && (await db.query("SELECT 1 FROM claims WHERE id = $1 AND assigned_approver_id = $2", [c.id, p.approverPersonId])).rows.length > 0;
    if (!c || !assigned) throw new ReviewError("not_found", "This claim is not in your queue", 404); // never reveal a claim that is not theirs
    const category = (await getCategoryVersion(db, c.categoryVersionId))!;
    const a = await getApprover(db, p.approverPersonId);
    if (category.health && !a?.healthCleared) throw new ReviewError("not_found", "This claim is not in your queue", 404);

    const f = await getFields(db, c.studentPersonId, ["name", "student_id"], keys).catch(() => ({ name: null, student_id: null }));
    const bank = (await db.query<{ account_last4: string }>(
      "SELECT account_last4 FROM bank_account_versions WHERE student_person_id = $1 AND status = 'verified' ORDER BY version DESC LIMIT 1", [c.studentPersonId])).rows[0];
    const flaggedStudent = (await db.query("SELECT 1 FROM student_flags WHERE person_id = $1 LIMIT 1", [c.studentPersonId])).rows.length > 0;
    const d = (await db.query<{ purpose: string; bill_number: string; vendor: string; bill_date: string | null; emergency_kind: string | null; items: { description: string; amountPaise: number }[] }>(
      "SELECT purpose, bill_number, vendor, to_char(bill_date, 'YYYY-MM-DD') AS bill_date, emergency_kind, items FROM claim_details WHERE claim_id = $1", [c.id])).rows[0];
    const docs = (await documentsFor(db, "claim", c.id)).map((x) => ({ documentId: x.documentId, versionId: x.id, kind: x.kind, version: x.version, scanStatus: x.scanStatus }));
    const allowance = await allowanceFor(db, c.studentPersonId, category, c.submittedAt ?? now, { exceptClaimId: c.id });
    const past = (await db.query<{ ref: string; name: string; amount: string | null; status: ClaimStatus; submitted_at: Date | null }>(
      `SELECT c.ref, v.name, COALESCE(c.amount_approved_paise, c.amount_requested_paise) AS amount, c.status, c.submitted_at
         FROM claims c JOIN category_versions v ON v.id = c.category_version_id
        WHERE c.student_person_id = $1 AND c.id <> $2 AND c.submitted_at IS NOT NULL ORDER BY c.submitted_at DESC LIMIT 10`, [c.studentPersonId, c.id])).rows;
    // Advances whose bill is still open; an overdue one stands out (an Emergency is never blocked by it, but the approver sees it).
    const bills = (await db.query<{ ref: string; status: ClaimStatus; bill_due_at: Date | null }>(
      `SELECT ref, status, bill_due_at FROM claims WHERE student_person_id = $1 AND claim_type = 'advance' AND status IN ('paid', 'bill_overdue', 'bill_submitted')
        ORDER BY bill_due_at NULLS LAST`, [c.studentPersonId])).rows;
    const due = (await db.query<{ due_at: Date }>("SELECT due_at FROM claim_assignments WHERE claim_id = $1 AND ended_at IS NULL", [c.id])).rows[0]?.due_at ?? null;

    await logView(db, { actorPersonId: p.approverPersonId, actorRole: "approver", entityType: "student", entityId: c.studentPersonId, subjectPersonId: c.studentPersonId, ...(ctx.requestId ? { requestId: ctx.requestId } : {}), ...(ctx.ip ? { ip: ctx.ip } : {}) }, keys);
    await touchApprover(db, p.approverPersonId, now);
    return {
      claim: c, emergency: category.emergency, health: category.health, categoryName: category.name, categoryMaxPaise: category.maxPaise, typicalPaise: category.typicalPaise,
      student: { personId: c.studentPersonId, name: f.name, studentId: f.student_id, bankLast4: bank?.account_last4 ?? null, flagged: flaggedStudent },
      flags: await claimFlags(db, c.id),
      details: { purpose: d?.purpose ?? "", billNumber: d?.bill_number ?? "", vendor: d?.vendor ?? "", billDate: d?.bill_date ?? null, emergencyKind: d?.emergency_kind ?? null, items: d?.items ?? [] },
      documents: docs,
      allowanceLeftPaise: allowance.leftPaise,
      pastClaims: past.map((r) => ({ ref: r.ref, categoryName: r.name, amountPaise: r.amount === null ? null : Number(r.amount), status: r.status, submittedAt: r.submitted_at })),
      openBills: bills.map((b) => ({ ref: b.ref, status: b.status, dueAt: b.bill_due_at, overdue: b.status === "bill_overdue" || (b.status === "paid" && b.bill_due_at !== null && b.bill_due_at <= now) })),
      dueAt: due,
    };
  });
}

const text = (s: string | undefined, what: string, min = 3, max = 1000): string => {
  const t = (s ?? "").trim();
  if (t.length < min || t.length > max) throw new ReviewError("invalid", `Write ${what} (${min} to ${max} characters)`);
  return t;
};

const rupees = (paise: number): string => `Rs ${rupeesText(paise)}`;

export type Decided = { status: ClaimStatus; amountApprovedPaise: number | null; funded?: "ready_to_pay" | "waiting_for_funds" };

/**
 * The approver's decision on a claim assigned to them. Approving checks their limit and today's cap; above the
 * second-approval threshold the claim waits for a second approver. A conflict of interest is recorded against the
 * student and the claim goes back to round-robin.
 */
export async function decideClaim(pool: Pool, p: { claimId: string; approverPersonId: string; decision: Decision }, now = new Date(), keys: Keys = getKeys()): Promise<Decided> {
  const d = p.decision;
  // The inputs are checked before anything is locked.
  const note = d.kind === "approve" ? null : d.kind === "ask_info" ? text(d.question, "your question") : d.kind === "reject" ? text(d.note, "why it is rejected") : text(d.note, d.kind === "conflict" ? "what the conflict is" : "why only part is approved");
  if (d.kind === "reject" && !(d.reason in REJECT_REASONS)) throw new ReviewError("invalid", "Choose a reason from the list");
  if (d.kind === "approve_part" && (!Number.isSafeInteger(d.amountPaise) || d.amountPaise <= 0)) throw new ReviewError("invalid", "Enter the amount to approve");

  return withTransaction(pool, async (db) => {
    const c = await getClaim(db, p.claimId, { lock: true });
    const assigned = c && (await db.query("SELECT 1 FROM claims WHERE id = $1 AND assigned_approver_id = $2", [c.id, p.approverPersonId])).rows.length > 0;
    if (!c || !assigned) throw new ReviewError("not_found", "This claim is not in your queue", 404);
    if (!DECIDABLE.includes(c.status)) throw new ReviewError("not_waiting", "This claim is not waiting for a decision", 409);
    const a = await getApprover(db, p.approverPersonId, { lock: true });
    if (!a) throw new ApproverError("not_approver", "You are not an approver");
    if (a.status !== "active") throw new ApproverError("not_active", a.status === "paused" ? "You are paused: ask a sponsor to resume you" : "You are no longer an approver");
    const actor = { kind: "staff" as const, personId: p.approverPersonId, role: "approver" as const };
    const requested = c.amountRequestedPaise!;
    await touchApprover(db, p.approverPersonId, now);

    if (d.kind === "conflict") {
      await db.query("INSERT INTO approver_conflicts (approver_person_id, student_person_id, reason, added_by, added_at) VALUES ($1,$2,$3,$1,$4) ON CONFLICT DO NOTHING",
        [p.approverPersonId, c.studentPersonId, note, now]);
      await returnStudentClaims(db, p.approverPersonId, c.studentPersonId, "returned to round-robin: the approver declared a conflict of interest", now);
      return { status: c.status, amountApprovedPaise: c.amountApprovedPaise };
    }

    // A flagged claim is opened for decision first (the flags stay on it).
    if (c.status === "flagged") await transition(db, { claimId: c.id, to: "awaiting_approver", actor: { kind: "system" }, reason: "opened by the approver" }, now, keys);
    const vars = { claim: c.ref };
    if (d.kind === "ask_info") {
      if (c.status === "appealed") throw new ReviewError("not_waiting", "An appeal is decided as it stands: approve, approve part or reject it", 409);
      await transition(db, { claimId: c.id, to: "info_requested", actor, reason: note }, now, keys);
      await notify(db, { personId: c.studentPersonId, template: "claim.info_requested", vars: { ...vars, question: note! }, dedupeKey: `claim.info_requested:${c.id}:${now.getTime()}` }, now);
      return { status: "info_requested", amountApprovedPaise: null };
    }
    if (d.kind === "reject") {
      const reason = `${REJECT_REASONS[d.reason]}: ${note}`;
      await transition(db, { claimId: c.id, to: "rejected", actor, reason }, now, keys);
      await notify(db, { personId: c.studentPersonId, template: "claim.rejected", vars: { ...vars, reason }, dedupeKey: `claim.rejected:${c.id}:${now.getTime()}` }, now);
      return { status: "rejected", amountApprovedPaise: null };
    }

    const amount = d.kind === "approve" ? requested : d.amountPaise;
    if (d.kind === "approve_part" && amount >= requested) throw new ReviewError("invalid", "A part approval is less than the amount asked for; to approve all of it, approve");
    await assertMayApprove(db, p.approverPersonId, amount, now);
    await db.query("UPDATE claims SET amount_approved_paise = $2 WHERE id = $1", [c.id, amount]);
    const rules = routeRulesOf((await ruleSetVersion(db, c.ruleVersion))!.values);

    if (d.kind === "approve_part") {
      // The student accepts (or cancels) within the reply time; the claim's timer handles no reply.
      await transition(db, { claimId: c.id, to: "partly_approved", actor, reason: note }, now, keys);
      await notify(db, { personId: c.studentPersonId, template: "claim.partly_approved", vars: { ...vars, amount: rupees(amount), asked: rupees(requested), reason: note! }, dedupeKey: `claim.partly_approved:${c.id}:${now.getTime()}` }, now);
      return { status: "partly_approved", amountApprovedPaise: amount };
    }
    if (needsSecondApproval(amount, rules)) {
      await transition(db, { claimId: c.id, to: "awaiting_second_approval", actor }, now, keys);
      return { status: "awaiting_second_approval", amountApprovedPaise: amount };
    }
    await transition(db, { claimId: c.id, to: "approved", actor }, now, keys);
    const funded = await fundApprovedClaim(db, { claimId: c.id, actor }, now, keys);
    await notify(db, { personId: c.studentPersonId, template: "claim.approved", vars: { ...vars, amount: rupees(amount) }, dedupeKey: `claim.approved:${c.id}` }, now);
    return { status: "approved", amountApprovedPaise: amount, funded };
  });
}
