import { allowanceFor } from "./allowance";
import { getCategoryVersion } from "./categories";
import type { Claim } from "./claims";
import type { Db } from "./db-types";
import { DomainError } from "./domain-error";
import { claimFlags } from "./fraud";
import { formatRupees } from "./money";

/**
 * Exceptional decisions (requirements v1.1, FR-14 and section 5: "Exceptional decisions require a recorded
 * rationale"; section 4: full sponsorship "with recorded rationale"). A decision is exceptional when it goes past
 * the usual rules: approving a claim that was flagged, more than the student has left in the category, or the whole
 * cost (the student paying nothing); or when the decider marks it so. It needs the decider's rationale, and the
 * reasons and rationale are kept with the claim for good (exceptional_decisions, write-once).
 */
export const EXCEPTION_REASONS = {
  flagged: "Approved although the claim or the student is flagged",
  over_allowance: "More than the student has left in the category",
  full_cost: "The whole cost: the student pays nothing",
  marked: "Marked exceptional by the decider",
} as const;
export type ExceptionReason = keyof typeof EXCEPTION_REASONS;
/** The length the database also checks. */
export const RATIONALE = { min: 10, max: 1000 } as const;

export class ExceptionError extends DomainError {
  constructor(message: string) { super("invalid", message, 400); }
}

export interface ExceptionFacts { flagged: boolean; allowanceLeftPaise: number; totalCostPaise: number | null }

/** The facts that make a decision on this claim exceptional, read once. */
export async function exceptionFacts(db: Db, c: Claim, now: Date): Promise<ExceptionFacts> {
  const category = (await getCategoryVersion(db, c.categoryVersionId))!;
  const student = (await db.query("SELECT 1 FROM student_flags WHERE person_id = $1 LIMIT 1", [c.studentPersonId])).rows.length > 0;
  const total = (await db.query<{ t: string | null }>("SELECT total_cost_paise AS t FROM claim_details WHERE claim_id = $1", [c.id])).rows[0]?.t ?? null;
  return {
    flagged: student || (await claimFlags(db, c.id)).length > 0,
    allowanceLeftPaise: (await allowanceFor(db, c.studentPersonId, category, c.submittedAt ?? now, { exceptClaimId: c.id })).leftPaise,
    totalCostPaise: total === null ? null : Number(total),
  };
}

/** Why approving `amountPaise` (null for a rejection) is exceptional. Empty means it is a usual decision. Pure. */
export function exceptionReasons(f: ExceptionFacts, amountPaise: number | null, marked: boolean): ExceptionReason[] {
  const out: ExceptionReason[] = [];
  if (amountPaise !== null) {
    if (f.flagged) out.push("flagged");
    if (amountPaise > f.allowanceLeftPaise) out.push("over_allowance");
    if (f.totalCostPaise !== null && amountPaise >= f.totalCostPaise) out.push("full_cost");
  }
  if (marked) out.push("marked");
  return out;
}

/** The reasons in words, for an error or a screen: "More than the student has left in the category (₹2,000 left)". */
export const reasonWords = (reasons: readonly ExceptionReason[], f?: ExceptionFacts): string[] =>
  reasons.map((r) => (r === "over_allowance" && f ? `${EXCEPTION_REASONS[r]} (${formatRupees(f.allowanceLeftPaise)} left)` : EXCEPTION_REASONS[r]));

/** Checks the rationale for an exceptional decision; returns it trimmed. Throws, naming the reasons, when it is missing. */
export function requireRationale(reasons: readonly ExceptionReason[], rationale: string | undefined, f?: ExceptionFacts): string | null {
  if (reasons.length === 0) return null;
  const r = (rationale ?? "").trim();
  if (r.length < RATIONALE.min || r.length > RATIONALE.max) {
    throw new ExceptionError(`This is an exceptional decision (${reasonWords(reasons, f).join("; ")}). Write why, in ${RATIONALE.min} to ${RATIONALE.max} characters.`);
  }
  return r;
}

export async function recordException(
  db: Db, p: { claimId: string; toStatus: string; amountPaise: number | null; reasons: readonly ExceptionReason[]; rationale: string; decidedBy: string; decidedAs: "approver" | "sponsor"; now: Date },
): Promise<void> {
  await db.query(
    "INSERT INTO exceptional_decisions (claim_id, to_status, amount_paise, reasons, rationale, decided_by, decided_as, decided_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
    [p.claimId, p.toStatus, p.amountPaise, p.reasons, p.rationale, p.decidedBy, p.decidedAs, p.now],
  );
}

export interface ExceptionalDecision { claimId: string; ref: string; toStatus: string; amountPaise: number | null; reasons: ExceptionReason[]; rationale: string; decidedAs: string; decidedAt: Date }

/** Exceptional decisions, newest first: of one claim, or the latest across the fund (for the sponsors' review). */
export async function exceptionalDecisions(db: Db, o: { claimId?: string; limit?: number } = {}): Promise<ExceptionalDecision[]> {
  const { rows } = await db.query<{ claim_id: string; ref: string; to_status: string; amount_paise: string | null; reasons: ExceptionReason[]; rationale: string; decided_as: string; decided_at: Date }>(
    `SELECT x.claim_id, c.ref, x.to_status, x.amount_paise, x.reasons, x.rationale, x.decided_as, x.decided_at
       FROM exceptional_decisions x JOIN claims c ON c.id = x.claim_id
      WHERE ($1::uuid IS NULL OR x.claim_id = $1) ORDER BY x.decided_at DESC LIMIT $2`, [o.claimId ?? null, o.limit ?? 50]);
  return rows.map((r) => ({ claimId: r.claim_id, ref: r.ref, toStatus: r.to_status, amountPaise: r.amount_paise === null ? null : Number(r.amount_paise), reasons: r.reasons, rationale: r.rationale, decidedAs: r.decided_as, decidedAt: r.decided_at }));
}
