import type { Pool } from "pg";
import { appendAudit } from "./audit";
import type { Keys } from "./crypto";
import { getKeys } from "./crypto";
import type { Db } from "./db-types";
import { DomainError } from "./domain-error";
import { reservedFor } from "./ledger";
import { ruleSetVersion } from "./settings";
import { formatRupees } from "./money";
import { istDate } from "./time";
import { withTransaction } from "./tx";

/**
 * A course paid on the institute's own dates (requirements v1.1, FR-07 and FR-08). The institute, not the fund, sets
 * the dates and amounts; the student copies them onto the claim. The fund's share (the amount approved, in full, in
 * part or as a percentage) is split over the dates in the same proportion: approving Rs 90,000 of a Rs 1,50,000 course
 * due as 30,000 + 40,000 + 40,000 + 40,000 pays 18,000 + 24,000 + 24,000 + 24,000, and the student pays the rest of each.
 *
 * The whole share is set aside when the claim is approved (it is a promise), and each part is paid from it: a part can
 * be paid from a few days before its date (the `instalment_lead_days` rule of the rules the claim was sent under). The
 * LAST part waits for the completion certificate or the learning reflection.
 */
export const INSTALMENTS = { min: 2, max: 12, reasonMin: 3, reasonMax: 300 } as const;

export interface Instalment { dueOn: string; amountPaise: number }
export interface PlanPart {
  no: number;
  /** The date now (after any change the fund recorded), and the one the student sent. */
  dueOn: string; sentDueOn: string;
  /** What the institute asks for on this date, and the fund's part of it. */
  institutePaise: number; fundPaise: number;
  paid: boolean;
  /** The first day this part may be paid: `leadDays` before its date. */
  payableFrom: string;
}
export interface Plan {
  totalPaise: number;
  /** The fund's share: the approved amount once decided, the amount asked for before. */
  fundPaise: number;
  /** The fund's share as a whole percentage of the total, for showing (the split uses exact paise). */
  sharePct: number;
  parts: PlanPart[];
  /** The next part to pay, or null when all are paid. */
  next: PlanPart | null;
  /** How many days before an institute date its part may be paid (the claim's own rules). */
  leadDays: number;
}

export class InstalmentError extends DomainError {
  constructor(code: "invalid" | "not_found" | "not_allowed", message: string) {
    super(code, message, code === "not_found" ? 404 : code === "not_allowed" ? 409 : 400);
  }
}

const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s);
/** A YYYY-MM-DD date `days` later (or earlier, when negative). */
export const shiftDate = (day: string, days: number): string => new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** What is wrong with a schedule the student typed, in plain words. Empty means it can be saved. */
export function instalmentProblems(list: readonly Instalment[]): string[] {
  const out: string[] = [];
  if (list.length === 0) return out;
  if (list.length < INSTALMENTS.min || list.length > INSTALMENTS.max) out.push(`institute dates: give ${INSTALMENTS.min} to ${INSTALMENTS.max} dates, or none`);
  list.forEach((p, n) => {
    if (!isDate(p.dueOn)) out.push(`institute date ${n + 1}: use the date the institute gave`);
    if (!Number.isSafeInteger(p.amountPaise) || p.amountPaise <= 0) out.push(`institute amount ${n + 1}: must be more than zero`);
  });
  if (out.length === 0) for (let n = 1; n < list.length; n++) if (list[n]!.dueOn <= list[n - 1]!.dueOn) { out.push("institute dates: put them in order, each after the one before"); break; }
  return out;
}

export const scheduleTotal = (list: readonly Instalment[]) => list.reduce((s, p) => s + p.amountPaise, 0);

/** The fund's part of each date: the same share of each, in whole paise, the last part taking what rounding leaves. */
export function fundShares(fundPaise: number, list: readonly Instalment[]): number[] {
  const total = scheduleTotal(list);
  const shares = list.map((p) => Math.floor((p.amountPaise * fundPaise) / total));
  shares[shares.length - 1]! += fundPaise - shares.reduce((s, x) => s + x, 0);
  return shares;
}

/** `pct` percent of the claim's total cost, in whole rupees (FR-08: "60:40"), or null when it has no total cost. */
export async function shareOfTotalCost(db: Db, claimId: string, pct: number): Promise<number | null> {
  const total = (await db.query<{ t: string | null }>("SELECT total_cost_paise AS t FROM claim_details WHERE claim_id = $1", [claimId])).rows[0]?.t;
  return total == null ? null : Math.round((Number(total) * pct) / 10_000) * 100;
}

/** The claim's schedule as it stands, or null when it is not a course paid on institute dates. */
export async function planOf(db: Db, claimId: string): Promise<Plan | null> {
  const r = (await db.query<{ claim_type: string; amount_requested_paise: string | null; amount_approved_paise: string | null; instalments: Instalment[] | null; rule_version: number }>(
    `SELECT c.claim_type, c.amount_requested_paise, c.amount_approved_paise, d.instalments, c.rule_version
       FROM claims c LEFT JOIN claim_details d ON d.claim_id = c.id WHERE c.id = $1`, [claimId])).rows[0];
  if (!r || r.claim_type !== "staged" || !r.instalments || r.instalments.length < INSTALMENTS.min) return null;
  const fundPaise = Number(r.amount_approved_paise ?? r.amount_requested_paise ?? 0);
  const list = r.instalments;
  const shares = fundPaise > 0 ? fundShares(fundPaise, list) : list.map(() => 0);
  const moved = new Map((await db.query<{ part_no: number; due_on: string }>(
    "SELECT DISTINCT ON (part_no) part_no, to_char(due_on, 'YYYY-MM-DD') AS due_on FROM instalment_date_changes WHERE claim_id = $1 ORDER BY part_no, changed_at DESC", [claimId],
  )).rows.map((m) => [m.part_no, m.due_on]));
  const paid = new Set((await db.query<{ tranche_no: number }>("SELECT tranche_no FROM payments WHERE claim_id = $1 AND status <> 'returned'", [claimId])).rows.map((p) => p.tranche_no));
  const leadDays = (await ruleSetVersion(db, r.rule_version))!.values.instalment_lead_days;
  const parts = list.map((p, i) => {
    const dueOn = moved.get(i + 1) ?? p.dueOn;
    return { no: i + 1, dueOn, sentDueOn: p.dueOn, institutePaise: p.amountPaise, fundPaise: shares[i]!, paid: paid.has(i + 1), payableFrom: shiftDate(dueOn, -leadDays) };
  });
  const totalPaise = scheduleTotal(list);
  return { totalPaise, fundPaise, sharePct: Math.round((fundPaise * 100) / totalPaise), parts, next: parts.find((p) => !p.paid) ?? null, leadDays };
}

const activeTakings = async (db: Db, claimId: string): Promise<number> =>
  Number((await db.query<{ s: string | null }>("SELECT sum(amount_paise) AS s FROM deduction_takings WHERE claim_id = $1 AND undone_at IS NULL", [claimId])).rows[0]!.s ?? 0);

/**
 * What is paid now for a claim that is READY TO PAY. For most claims it is all the money set aside for it. For a course
 * on institute dates it is the next part (less any money the student owed the fund, which comes off the first part).
 */
export async function payNowFor(db: Db, claimId: string): Promise<number> {
  const plan = await planOf(db, claimId);
  const reserved = await reservedFor(db, claimId);
  if (!plan?.next) return reserved;
  const due = plan.next.fundPaise - (plan.next.no === 1 ? await activeTakings(db, claimId) : 0);
  return Math.min(due, reserved);
}

/** For a course on institute dates: what is still to be set aside (the whole share less what is paid, taken or already set aside). */
export async function stillToSetAside(db: Db, claimId: string, plan: Plan): Promise<number> {
  const paid = Number((await db.query<{ s: string | null }>("SELECT sum(amount_paise) AS s FROM payments WHERE claim_id = $1 AND status <> 'returned'", [claimId])).rows[0]!.s ?? 0);
  return Math.max(0, plan.fundPaise - paid - (await activeTakings(db, claimId)) - (await reservedFor(db, claimId)));
}

/** Why the next part cannot be paid yet (its date is further away than the lead days), or null. */
export async function notDueYet(db: Db, claimId: string, now = new Date()): Promise<{ dueOn: string; from: string; no: number; count: number } | null> {
  const plan = await planOf(db, claimId);
  if (!plan?.next) return null;
  const from = plan.next.payableFrom;
  return istDate(now) < from ? { dueOn: plan.next.dueOn, from, no: plan.next.no, count: plan.parts.length } : null;
}

/** Whether the part just paid was the last, the one before the last (the proof comes next), or an earlier one. */
export async function afterPartPaid(db: Db, claimId: string, partNo: number): Promise<"last" | "before_last" | "more" | null> {
  const plan = await planOf(db, claimId);
  if (!plan) return null;
  const count = plan.parts.length;
  return partNo >= count ? "last" : partNo === count - 1 ? "before_last" : "more";
}

/**
 * The institute moved a date: a sponsor records the new one, with the reason. Only a part not yet paid, on a claim
 * still being paid. The amounts stay as sent (a different amount is a new claim).
 */
export async function changeInstalmentDate(
  pool: Pool, p: { claimId: string; partNo: number; dueOn: string; reason: string; changedBy: string }, now = new Date(), keys: Keys = getKeys(),
): Promise<void> {
  const reason = p.reason.trim();
  if (reason.length < INSTALMENTS.reasonMin || reason.length > INSTALMENTS.reasonMax) throw new InstalmentError("invalid", `Say why the date changed (${INSTALMENTS.reasonMin} to ${INSTALMENTS.reasonMax} characters)`);
  if (!isDate(p.dueOn)) throw new InstalmentError("invalid", "Use the new date the institute gave");
  await withTransaction(pool, async (db) => {
    const c = (await db.query<{ ref: string; status: string }>("SELECT ref, status FROM claims WHERE id = $1 FOR UPDATE", [p.claimId])).rows[0];
    const plan = c && await planOf(db, p.claimId);
    if (!c || !plan) throw new InstalmentError("not_found", "This claim has no institute dates");
    if (["draft", "rejected", "cancelled", "expired", "settled", "returned", "adjusted", "written_off"].includes(c.status)) throw new InstalmentError("not_allowed", "This claim is not being paid, so its dates cannot change");
    const part = plan.parts.find((x) => x.no === p.partNo);
    if (!part) throw new InstalmentError("not_found", "There is no such date on this claim");
    if (part.paid) throw new InstalmentError("not_allowed", "That part is already paid");
    const before = plan.parts[part.no - 2], after = plan.parts[part.no];
    if ((before && p.dueOn <= before.dueOn) || (after && p.dueOn >= after.dueOn)) throw new InstalmentError("invalid", "The new date must stay after the date before it and before the date after it");
    await db.query("INSERT INTO instalment_date_changes (claim_id, part_no, due_on, reason, changed_by, changed_at) VALUES ($1,$2,$3,$4,$5,$6)", [p.claimId, p.partNo, p.dueOn, reason, p.changedBy, now]);
    await appendAudit(db, { actorPersonId: p.changedBy, actorRole: "sponsor", action: "instalment.date_changed", entityType: "claim", entityId: p.claimId, reason: `${c.ref} part ${p.partNo}: ${part.dueOn} to ${p.dueOn} (${formatRupees(part.fundPaise)}): ${reason}` }, keys);
  });
}
