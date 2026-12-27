import type { Pool } from "pg";
import { appendAudit } from "./audit";
import { blindIndex, getKeys } from "./crypto";
import type { Keys } from "./crypto";
import type { Db } from "./db-types";
import { DomainError } from "./domain-error";
import { notDueYet, payNowFor } from "./instalments";
import { rupeesText } from "./money";
import { notifyRole } from "./notifications";
import { uniqueViolation } from "./pg-errors";
import type { RequestCtx } from "./request-context";
import { auditCtx } from "./request-context";
import { currentRuleSet } from "./settings";
import { DAY_MS, addIstDays, istDate, startOfIstDay } from "./time";
import { withTransaction } from "./tx";
import { approveAndExecute, requestAction } from "./two-person";
import type { PendingAction } from "./two-person";

/**
 * Safety switches on payments (issue #67, plan v0 section 20 S4).
 *
 * - Pause: any one sponsor pauses all payments (step-up at the route). The ready-to-pay list locks; students see
 *   "payments delayed". Resuming needs two different sponsors (a two-person request). A reconciliation mismatch
 *   (#64) opens the same kind of pause, resumed by a two-person sign-off.
 * - Daily payment limit (rule `daily_payment_limit_paise`, Rs 1,00,000): a payment that would pass it is stopped
 *   and sponsors are alerted. Raising the limit is a rule change, which needs two sponsors.
 * - Same bank account paid `same_account_hold_count` (3) times in `same_account_hold_days` (7) → the next payment
 *   to it is held until a sponsor reviews it.
 * - More than `manual_payments_per_day` (15) payments a day → sponsors are told (time for bulk payouts).
 *
 * The app never moves money: a sponsor pays in net banking, then records it. So the checks run when the sponsor
 * presses Pay (openForPayment) and on the list, before any money leaves. A payment already made is always recorded.
 */
export class SafetyError extends DomainError {
  constructor(code: "invalid" | "not_paused" | "already_requested" | "not_held" | "paused" | "limit_reached" | "account_hold" | "not_due_yet", message: string, extra: Record<string, unknown> = {}) {
    super(code, message, { invalid: 400, not_paused: 409, already_requested: 409, not_held: 409, paused: 423, limit_reached: 409, account_hold: 409, not_due_yet: 409 }[code], extra);
  }
}

const reasonText = (s: string | undefined, what: string) => {
  const r = s?.trim() ?? "";
  if (r.length < 3 || r.length > 500) throw new SafetyError("invalid", `Say why ${what} (3 to 500 characters)`);
  return r;
};

// ---------- the pause switch ----------
export type PauseKind = "manual" | "reconciliation";
export interface Pause { id: string; kind: PauseKind; reason: string; pausedBy: string | null; pausedAt: Date }
/** Which two-person request resumes which kind of pause. */
const RESUME_KIND = { manual: "payments.resume", reconciliation: "reconciliation.signoff" } as const;

export async function currentPause(db: Db): Promise<Pause | null> {
  const r = (await db.query<{ id: string; kind: PauseKind; reason: string; paused_by: string | null; paused_at: Date }>(
    "SELECT id, kind, reason, paused_by, paused_at FROM payment_pauses WHERE resumed_at IS NULL",
  )).rows[0];
  return r ? { id: r.id, kind: r.kind, reason: r.reason, pausedBy: r.paused_by, pausedAt: r.paused_at } : null;
}

/** Opens a pause in the caller's transaction, or returns the one already open. Sponsors are told. */
export async function openPause(db: Db, p: { kind: PauseKind; reason: string; pausedBy: string | null }, ctx: RequestCtx = {}, now = new Date(), keys: Keys = getKeys()): Promise<{ pauseId: string; alreadyPaused: boolean }> {
  const ins = await db.query<{ id: string }>(
    "INSERT INTO payment_pauses (kind, reason, paused_by, paused_at) VALUES ($1,$2,$3,$4) ON CONFLICT ((true)) WHERE resumed_at IS NULL DO NOTHING RETURNING id",
    [p.kind, p.reason, p.pausedBy, now],
  );
  if (!ins.rows[0]) return { pauseId: (await currentPause(db))!.id, alreadyPaused: true };
  const pauseId = ins.rows[0].id;
  await appendAudit(db, { actorPersonId: p.pausedBy, actorRole: p.pausedBy ? "sponsor" : "system", action: "payments.paused", entityType: "payment_pause", entityId: pauseId, reason: `${p.kind}: ${p.reason}`, ...auditCtx(ctx) }, keys);
  await notifyRole(db, "sponsor", { template: "payments.state_changed", vars: { state: "paused" }, dedupeKey: `payments.paused:${pauseId}` }, now);
  return { pauseId, alreadyPaused: false };
}

/** Statuses where the student is waiting for money: while payments are paused they are told "payments delayed". */
const AWAITING_MONEY: ReadonlySet<string> = new Set(["approved", "auto_approved", "waiting_for_funds", "ready_to_pay"]);
export async function paymentsDelayedFor(db: Db, claimStatus: string): Promise<boolean> {
  return AWAITING_MONEY.has(claimStatus) && (await currentPause(db)) !== null;
}

/** One sponsor stops all payments at once. Pausing again while paused changes nothing. */
export async function pausePayments(pool: Pool, p: { sponsorPersonId: string; reason: string }, ctx: RequestCtx = {}, now = new Date(), keys: Keys = getKeys()) {
  const reason = reasonText(p.reason, "payments are paused");
  return withTransaction(pool, (db) => openPause(db, { kind: "manual", reason, pausedBy: p.sponsorPersonId }, ctx, now, keys));
}

/** A sponsor asks to resume. Nothing changes until a different sponsor approves (approveResume). */
export async function requestResume(pool: Pool, p: { sponsorPersonId: string; reason: string }, now = new Date(), keys: Keys = getKeys()): Promise<string> {
  const reason = reasonText(p.reason, "payments can resume");
  return withTransaction(pool, async (db) => {
    const pause = await currentPause(db);
    if (!pause) throw new SafetyError("not_paused", "Payments are not paused");
    const waiting = (await db.query<{ id: string }>("SELECT id FROM two_person_actions WHERE subject = $1 AND status = 'pending' AND expires_at > $2", [pause.id, now])).rows[0];
    if (waiting) throw new SafetyError("already_requested", "A request to resume is already waiting for a second sponsor", { actionId: waiting.id });
    return requestAction(db, { kind: RESUME_KIND[pause.kind], initiatedBy: p.sponsorPersonId, subject: pause.id, reason }, now, keys);
  });
}

/** The second sponsor approves: payments resume in the same transaction. The person who asked cannot approve. */
export async function approveResume(
  pool: Pool, p: { id: string; approvedBy: string }, now = new Date(), keys: Keys = getKeys(),
  /** Runs in the same transaction before payments resume (the reconciliation sign-off records what it accepted). */
  onResume?: (db: Db, action: PendingAction) => Promise<void>,
): Promise<{ pauseId: string }> {
  return approveAndExecute(pool, p, async (db, action) => {
    if (onResume) await onResume(db, action);
    const r = await db.query<{ id: string }>(
      "UPDATE payment_pauses SET resume_action_id = $2, resumed_by = $3, resume_approved_by = $4, resumed_at = $5 WHERE id = $1 AND resumed_at IS NULL RETURNING id",
      [action.subject, action.id, action.initiatedBy, p.approvedBy, now],
    );
    if (!r.rows[0]) throw new SafetyError("not_paused", "Payments are not paused");
    await appendAudit(db, { actorPersonId: p.approvedBy, actorRole: "sponsor", action: "payments.resumed", entityType: "payment_pause", entityId: r.rows[0].id, reason: `asked by ${action.initiatedBy}: ${action.reason ?? ""}` }, keys);
    await notifyRole(db, "sponsor", { template: "payments.state_changed", vars: { state: "resumed" }, dedupeKey: `payments.resumed:${r.rows[0].id}` }, now);
    return { pauseId: r.rows[0].id };
  }, now, keys);
}

// ---------- limits ----------
/** A keyed fingerprint of a bank account (bank code + number), the same for every student who gives it. */
export const payeeIndex = (payee: { accountNumber: string; ifsc: string }, keys: Keys = getKeys()): string =>
  blindIndex(keys.index, "bank_account", `${payee.ifsc.slice(0, 4)}:${payee.accountNumber}`).toString("hex");

export interface Gate { code: "paused" | "limit_reached" | "account_hold" | "not_due_yet"; message: string; extra?: Record<string, unknown> }

/** Today's payments (recorded, plus claims other sponsors are paying right now), against the daily limit. */
export async function dailyLimit(db: Db, now = new Date(), exceptClaimId?: string): Promise<{ limitPaise: number; usedPaise: number; leftPaise: number; count: number }> {
  const [since, until] = [startOfIstDay(now), addIstDays(now, 1)]; // this day in India, and only this day
  const paid = (await db.query<{ total: string | null; n: string }>(
    "SELECT sum(amount_paise) AS total, count(*) AS n FROM payments WHERE status <> 'returned' AND recorded_at >= $1 AND recorded_at < $2", [since, until],
  )).rows[0]!;
  let usedPaise = Number(paid.total ?? 0);
  const opened = await db.query<{ claim_id: string }>(
    "SELECT claim_id FROM payment_openings WHERE opened_at >= $1 AND opened_at < $2 AND claim_id IS DISTINCT FROM $3::uuid", [since, until, exceptClaimId ?? null],
  );
  for (const o of opened.rows) usedPaise += await payNowFor(db, o.claim_id);
  const limitPaise = (await currentRuleSet(db)).values.daily_payment_limit_paise;
  return { limitPaise, usedPaise, leftPaise: Math.max(0, limitPaise - usedPaise), count: Number(paid.n) };
}

/**
 * Whether this claim may be paid to this account now, or what stops it: the pause, the same-account hold, or the
 * daily limit. Null means go ahead.
 */
export async function paymentGate(
  db: Db, p: { claimId: string; payeeIndex: string; amountPaise: number; /** Earlier lines to the same account in the batch being made (#68). */ sameAccountInBatch?: number }, now = new Date(),
): Promise<Gate | null> {
  if (await currentPause(db)) return { code: "paused", message: "Payments are paused" };
  // A course on institute dates: a part is paid from its lead days before the institute's date (the claim's rules), not earlier.
  const early = await notDueYet(db, p.claimId, now);
  if (early) return { code: "not_due_yet", message: `Part ${early.no} of ${early.count} is due to the institute on ${early.dueOn}: it can be paid from ${early.from}`, extra: { dueOn: early.dueOn, from: early.from } };
  const hold = await accountHold(db, p, now);
  if (hold) return hold;
  const day = await dailyLimit(db, now, p.claimId);
  if (p.amountPaise > day.leftPaise) {
    return { code: "limit_reached", message: `Today's payment limit of Rs ${rupeesText(day.limitPaise)} would be passed (Rs ${rupeesText(day.leftPaise)} left today)`, extra: { leftPaise: day.leftPaise, limitPaise: day.limitPaise } };
  }
  return null;
}

/** Same bank account paid too often recently, and no sponsor has reviewed this claim's payment to it. */
async function accountHold(db: Db, p: { claimId: string; payeeIndex: string; sameAccountInBatch?: number }, now: Date): Promise<Gate | null> {
  const rules = (await currentRuleSet(db)).values;
  const recent = Number((await db.query<{ n: string }>(
    // Payments made, and payments on their way in an exported bank batch (#68) for other claims.
    `SELECT (SELECT count(*) FROM payments WHERE payee_index = $1 AND status <> 'returned' AND recorded_at > $2 AND recorded_at <= $3)
          + (SELECT count(*) FROM payment_batch_items WHERE payee_index = $1 AND status = 'exported' AND claim_id <> $4) AS n`,
    [p.payeeIndex, new Date(now.getTime() - rules.same_account_hold_days * DAY_MS), now, p.claimId],
  )).rows[0]!.n) + (p.sameAccountInBatch ?? 0);
  if (recent < rules.same_account_hold_count) return null;
  const reviewed = (await db.query("SELECT 1 FROM payment_hold_releases WHERE claim_id = $1 AND payee_index = $2", [p.claimId, p.payeeIndex])).rows.length > 0;
  return reviewed ? null : { code: "account_hold", message: `This bank account was paid ${recent} times in the last ${rules.same_account_hold_days} days. A sponsor must review it before it is paid again.`, extra: { recent } };
}

/** Throws when the gate is closed. Then run `afterRefusal` outside the refused transaction (the alert must survive it). */
export function assertGateOpen(gate: Gate | null): void {
  if (gate) throw new SafetyError(gate.code, gate.message, gate.extra ?? {});
}

/** Tells sponsors that today's limit stopped a payment (once a day). In its own transaction: the refusal rolls back. */
export async function afterRefusal(pool: Pool, e: unknown, now = new Date()): Promise<void> {
  if (!(e instanceof SafetyError) || e.code !== "limit_reached") return;
  await withTransaction(pool, (db) => notifyRole(db, "sponsor", { template: "payments.limit_reached", vars: { limit: rupeesText(Number(e.extra.limitPaise)) }, dedupeKey: `payments.limit_reached:${istDate(now)}` }, now));
}

/** After a payment is recorded (same transaction): alerts for a day past the limit or past the manual-payment count. */
export async function afterRecorded(db: Db, now = new Date()): Promise<void> {
  const day = await dailyLimit(db, now);
  if (day.usedPaise > day.limitPaise) {
    await notifyRole(db, "sponsor", { template: "payments.limit_reached", vars: { limit: rupeesText(day.limitPaise) }, dedupeKey: `payments.limit_reached:${istDate(now)}` }, now);
  }
  const most = (await currentRuleSet(db)).values.manual_payments_per_day;
  if (day.count > most) {
    await notifyRole(db, "sponsor", { template: "payments.many_manual", vars: { count: day.count, most }, dedupeKey: `payments.many_manual:${istDate(now)}` }, now);
  }
}

/** A sponsor has reviewed a same-account hold: this claim may be paid to this account. Recorded and audited. */
export async function releaseAccountHold(db: Db, p: { claimId: string; payeeIndex: string; sponsorPersonId: string; note: string }, now = new Date(), keys: Keys = getKeys()): Promise<void> {
  const note = reasonText(p.note, "this account may be paid again");
  if (!(await accountHold(db, p, now))) throw new SafetyError("not_held", "This payment is not held for its bank account");
  try {
    await db.query("INSERT INTO payment_hold_releases (claim_id, payee_index, released_by, note, released_at) VALUES ($1,$2,$3,$4,$5)", [p.claimId, p.payeeIndex, p.sponsorPersonId, note, now]);
  } catch (e) {
    if (uniqueViolation(e) === "payment_hold_releases_claim_id_payee_index_key") throw new SafetyError("not_held", "This hold was already reviewed");
    throw e;
  }
  await appendAudit(db, { actorPersonId: p.sponsorPersonId, actorRole: "sponsor", action: "payments.account_hold_reviewed", entityType: "claim", entityId: p.claimId, reason: note }, keys);
}
