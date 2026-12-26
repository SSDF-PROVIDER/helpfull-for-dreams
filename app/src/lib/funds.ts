import type { Pool } from "pg";
import { getClaim, transition } from "./claims";
import type { Actor, Claim } from "./claims";
import { getKeys } from "./crypto";
import type { Keys } from "./crypto";
import type { Db } from "./db-types";
import { DomainError } from "./domain-error";
import { notDueYet, payNowFor, planOf, stillToSetAside } from "./instalments";
import type { Plan } from "./instalments";
import { poolSummary, reserve } from "./ledger";
import { ADVISORY_LOCKS } from "./locks";
import { rupeesText } from "./money";
import { activeWithRole, notify, notifyRole } from "./notifications";
import { currentRuleSet, ruleSetVersion } from "./settings";
import { DAY_MS, istDate } from "./time";
import { withTransaction } from "./tx";
import { deductionToTake, takeDeductions } from "./recovery";

/**
 * Reservation and the waiting-for-funds queue (issue #61, plan v0 section 6).
 *
 * When a claim is approved, its amount is set aside in the ledger (trust_bank → reserved) and it becomes READY TO
 * PAY; if the pool cannot cover it, or claims ahead of it are already waiting, it goes to WAITING FOR FUNDS (which
 * expires after 60 days, see the claim clocks). Whenever money arrives the queue is served in order: Emergency
 * claims first, then the oldest approval. A claim too big for the money there is gets passed over, so smaller ones
 * behind it are paid and the money does not sit idle; but once it has waited `queue_protect_days` (14), nobody
 * behind it is paid until it is, so a big claim is never passed over for ever (0 days = strict order). Money set
 * aside goes back to the pool when the claim is cancelled or expires (claims.ts).
 *
 * One lock (below) serialises every reservation decision, so the order holds even with many sponsors and
 * approvers at once; the ledger separately refuses to overdraw the pool.
 */

export class FundsError extends DomainError {
  constructor(code: "not_approved", message: string) {
    super(code, message, 409);
  }
}

/**
 * What is paid now: the approved amount, or for a staged (course) claim the first part, at the share the claim was
 * submitted with (stored on the claim, #43; the rules in force then when none was stored), and once that part is paid
 * the rest (#74).
 */
export async function amountDueNow(db: Db, c: Claim): Promise<number> {
  const amount = c.amountApprovedPaise ?? c.amountRequestedPaise;
  if (amount === null) throw new Error(`claim ${c.ref} has no amount`);
  if (c.claimType !== "staged") return amount;
  const plan = await planOf(db, c.id); // a course on institute dates: the whole share is set aside at once
  if (plan) return stillToSetAside(db, c.id, plan);
  const stored = (await db.query<{ first_part_pct: number | null }>("SELECT first_part_pct FROM claims WHERE id = $1", [c.id])).rows[0]?.first_part_pct ?? null;
  const pct = stored ?? (await ruleSetVersion(db, c.ruleVersion))!.values.course_first_part_pct;
  const first = Math.floor((amount * pct) / 100);
  const firstPaid = await db.query("SELECT 1 FROM payments WHERE claim_id = $1 AND tranche_no = 1 AND status <> 'returned'", [c.id]);
  return firstPaid.rows.length > 0 ? amount - first : first;
}

interface QueueRow { id: string; ref: string; emergency: boolean; approved_at: Date; status_changed_at: Date }

/**
 * Claims in one status in the order money goes to them: Emergency first, then the oldest approval. The one
 * definition of payment order, used by the queue here and by the ready-to-pay list.
 */
export async function inPaymentOrder(db: Db, status: "waiting_for_funds" | "ready_to_pay"): Promise<QueueRow[]> {
  return (await db.query<QueueRow>(
    `SELECT c.id, c.ref, v.emergency, c.status_changed_at,
            (SELECT min(e.occurred_at) FROM claim_events e WHERE e.claim_id = c.id AND e.to_status IN ('approved', 'auto_approved')) AS approved_at
       FROM claims c JOIN category_versions v ON v.id = c.category_version_id
      WHERE c.status = $1
      ORDER BY v.emergency DESC, approved_at, c.ref`, [status],
  )).rows;
}

/** Whether the claim was made in an Emergency category (its category version says). */
const isEmergency = async (db: Db, c: Claim): Promise<boolean> =>
  (await db.query<{ emergency: boolean }>("SELECT emergency FROM category_versions WHERE id = $1", [c.categoryVersionId])).rows[0]!.emergency;

async function setAside(db: Db, c: Claim, actor: Actor, now: Date, keys: Keys): Promise<boolean> {
  const plan = await planOf(db, c.id);
  if (plan) return setAsidePlan(db, c, plan, actor, now, keys);
  const due = await amountDueNow(db, c);
  const take = await deductionToTake(db, c.studentPersonId, due); // money the student owes the fund comes off this payment (#73)
  const r = await reserve(db, { amountPaise: due - take, sourceType: "claim", sourceId: c.id, ref: c.ref, createdBy: actor.kind === "system" ? null : actor.personId }, now);
  if (!r.ok) return false;
  if (take > 0) await takeDeductions(db, c, take, due - take, now);
  await transition(db, { claimId: c.id, to: "ready_to_pay", actor: { kind: "system" }, reason: "money set aside" }, now, keys);
  // An Emergency is paid at once: the sponsors are told now (by SMS too), not in the daily digest (plan section 10).
  if (await isEmergency(db, c)) await notifyRole(db, "sponsor", { template: "emergency.ready_to_pay", vars: { claim: c.ref }, dedupeKey: `emergency.ready_to_pay:${c.id}:${now.getTime()}` }, now);
  return true;
}

/**
 * A course on institute dates: the whole share is set aside the first time (it is a promise), less what the student
 * owes the fund, which comes off the first part. Later parts, and the last one after the proof, find it already there.
 */
async function setAsidePlan(db: Db, c: Claim, plan: Plan, actor: Actor, now: Date, keys: Keys): Promise<boolean> {
  const need = await stillToSetAside(db, c.id, plan);
  if (need > 0) {
    const first = plan.next?.no === 1 && plan.parts.every((x) => !x.paid);
    const take = first ? await deductionToTake(db, c.studentPersonId, plan.next!.fundPaise) : 0;
    const r = await reserve(db, { amountPaise: need - take, sourceType: "claim", sourceId: c.id, ref: c.ref, createdBy: actor.kind === "system" ? null : actor.personId, memo: `the fund's share of ${plan.parts.length} institute dates` }, now);
    if (!r.ok) return false;
    if (take > 0) await takeDeductions(db, c, take, plan.next!.fundPaise - take, now);
  }
  await transition(db, { claimId: c.id, to: "ready_to_pay", actor: { kind: "system" }, reason: need > 0 ? "money set aside for every institute date" : "the next part is already set aside" }, now, keys);
  return true;
}

/** Waited long enough that nobody behind it may be paid first. For a waiting claim, its status changed when it began to wait. */
const isProtected = (w: QueueRow, protectDays: number, now: Date) => now.getTime() - w.status_changed_at.getTime() >= protectDays * DAY_MS;

interface Served { funded: string[]; stillWaiting: number; newcomerReached: boolean; newcomerFunded: boolean }

/**
 * One pass over the queue in payment order; call it holding the queue lock. Each claim the money covers is set
 * aside. One it does not cover is passed over, unless it is protected (waited queue_protect_days): then the pass
 * stops. `newcomer` is a claim just approved, placed where it belongs: after the Emergencies already waiting if it
 * is one, otherwise last. So a new claim never takes money ahead of an older one that it would also cover.
 */
async function serve(db: Db, now: Date, keys: Keys, newcomer?: { claim: Claim; emergency: boolean; actor: Actor }): Promise<Served> {
  const protectDays = (await currentRuleSet(db)).values.queue_protect_days;
  const queue = await inPaymentOrder(db, "waiting_for_funds");
  if (newcomer) {
    const firstNormal = queue.findIndex((w) => !w.emergency);
    const at = newcomer.emergency && firstNormal !== -1 ? firstNormal : queue.length;
    queue.splice(at, 0, { id: newcomer.claim.id, ref: newcomer.claim.ref, emergency: newcomer.emergency, approved_at: now, status_changed_at: now });
  }
  const out: Served = { funded: [], stillWaiting: 0, newcomerReached: false, newcomerFunded: false };
  let blocked = false;
  for (const w of queue) {
    const isNew = w.id === newcomer?.claim.id;
    if (blocked) { if (!isNew) out.stillWaiting++; continue; }
    if (isNew) out.newcomerReached = true;
    const c = isNew ? newcomer!.claim : (await getClaim(db, w.id, { lock: true }))!;
    if (await setAside(db, c, isNew ? newcomer!.actor : { kind: "system" }, now, keys)) {
      out.funded.push(w.ref);
      if (isNew) out.newcomerFunded = true;
      continue;
    }
    if (!isNew) out.stillWaiting++;
    if (isProtected(w, protectDays, now)) blocked = true; // it is paid before anyone behind it
  }
  return out;
}

/**
 * Call in the same transaction that approves a claim (approved or auto-approved). Sets the money aside and makes
 * the claim READY TO PAY, or puts it in the queue. Returns where it went.
 */
export async function fundApprovedClaim(db: Db, p: { claimId: string; actor: Actor }, now = new Date(), keys: Keys = getKeys()): Promise<"ready_to_pay" | "waiting_for_funds"> {
  await db.query("SELECT pg_advisory_xact_lock($1)", [ADVISORY_LOCKS.fundsQueue]);
  const c = await getClaim(db, p.claimId, { lock: true });
  // An approved claim, or a course whose completion proof was just verified (its part 2, #74).
  if (!c || (c.status !== "approved" && c.status !== "auto_approved" && c.status !== "proof_submitted")) throw new FundsError("not_approved", "Only an approved claim can be funded");
  const emergency = await isEmergency(db, c);
  // The queue is served first with this claim in its place, so it never takes money ahead of an older claim.
  const r = await serve(db, now, keys, { claim: c, emergency, actor: p.actor });
  if (r.newcomerFunded) return "ready_to_pay";
  await transition(db, { claimId: c.id, to: "waiting_for_funds", actor: { kind: "system" }, reason: r.newcomerReached ? "not enough money in the fund" : "a claim that has waited longer is paid first" }, now, keys);
  return "waiting_for_funds";
}

export interface QueueReport { funded: string[]; stillWaiting: number }

/** Sets money aside for every waiting claim it can, in order (see serve). Safe to run any time, and twice. */
export async function processFundsQueue(pool: Pool, now = new Date(), keys: Keys = getKeys()): Promise<QueueReport> {
  return withTransaction(pool, async (db) => {
    await db.query("SELECT pg_advisory_xact_lock($1)", [ADVISORY_LOCKS.fundsQueue]);
    const { funded, stillWaiting } = await serve(db, now, keys);
    return { funded, stillWaiting };
  });
}

/** Sponsors' view of the queue, in payment order. `protected`: waited long enough that it is paid before anyone behind it. */
export async function fundsQueue(db: Db, now = new Date()): Promise<{ position: number; claimId: string; ref: string; emergency: boolean; approvedAt: Date; waitingSince: Date; protected: boolean; amountPaise: number }[]> {
  const protectDays = (await currentRuleSet(db)).values.queue_protect_days;
  const out = [];
  let position = 1;
  for (const w of await inPaymentOrder(db, "waiting_for_funds")) {
    out.push({
      position: position++, claimId: w.id, ref: w.ref, emergency: w.emergency, approvedAt: w.approved_at, waitingSince: w.status_changed_at,
      protected: isProtected(w, protectDays, now), amountPaise: await amountDueNow(db, (await getClaim(db, w.id))!),
    });
  }
  return out;
}

/** Days of payments the low-pool alert looks back over to find the average. */
export const AVERAGE_WINDOW_DAYS = 28;

export interface PoolCheck { availablePaise: number; thresholdPaise: number; twoWeeksOfPaymentsPaise: number; low: boolean; waiting: number }

/** Low when the free pool is below the alert level or below two weeks of average payments. */
export async function checkPool(db: Db, now = new Date()): Promise<PoolCheck> {
  const { availablePaise } = await poolSummary(db);
  const rules = (await currentRuleSet(db)).values;
  // Every recorded payment passes through payments_unconfirmed, so money entering it is what was paid.
  const paid = Number((await db.query<{ total: string | null }>(
    `SELECT sum(e.amount_paise) AS total FROM ledger_entries e JOIN ledger_transactions t ON t.id = e.transaction_id
      WHERE e.account = 'payments_unconfirmed' AND e.amount_paise > 0 AND t.reverses IS NULL AND t.created_at > $1
        AND NOT EXISTS (SELECT 1 FROM ledger_transactions r WHERE r.reverses = t.id)`, // a payment the bank returned was not paid
    [new Date(now.getTime() - AVERAGE_WINDOW_DAYS * DAY_MS)],
  )).rows[0]!.total ?? 0);
  const twoWeeks = Math.round((paid * 14) / AVERAGE_WINDOW_DAYS);
  const thresholdPaise = Math.max(rules.low_pool_alert_paise, twoWeeks);
  const waiting = Number((await db.query<{ n: string }>("SELECT count(*) AS n FROM claims WHERE status = 'waiting_for_funds'")).rows[0]!.n);
  return { availablePaise, thresholdPaise, twoWeeksOfPaymentsPaise: twoWeeks, low: availablePaise < thresholdPaise, waiting };
}


/**
 * Daily, to every sponsor (plan section 10), one message: how many claims are ready to pay, how many wait for funds, and how many
 * payments, donations and student returns wait for their confirmation (recorded by someone else: nobody confirms their own). Sent
 * only to a sponsor it has something for, once a day.
 */
export async function sendSponsorDigest(pool: Pool, now = new Date()): Promise<{ sent: number }> {
  // The amounts the sponsors' own screens show: what is set aside (ready to pay) and what each waiting claim needs now.
  // A course part whose institute date is more than 7 days away is not ready yet, so it is left out until then.
  const ready = [];
  for (const r of await inPaymentOrder(pool, "ready_to_pay")) if (!(await notDueYet(pool, r.id, now))) ready.push(r);
  let readyPaise = 0;
  for (const r of ready) readyPaise += await payNowFor(pool, r.id);
  const waiting = await fundsQueue(pool, now);
  const waitingPaise = waiting.reduce((s, w) => s + w.amountPaise, 0);
  // Everything unconfirmed, with who recorded it, counted once; each sponsor's share leaves out what they recorded themselves.
  const unconfirmed = (await pool.query<{ by: string; n: string }>(
    `SELECT by, count(*) AS n FROM (
       SELECT paid_by AS by FROM payments WHERE status = 'unconfirmed'
       UNION ALL SELECT recorded_by FROM donations WHERE status = 'unconfirmed'
       UNION ALL SELECT recorded_by FROM student_returns WHERE status = 'unconfirmed') u GROUP BY by`)).rows;
  const total = unconfirmed.reduce((s, r) => s + Number(r.n), 0);
  const own = new Map(unconfirmed.map((r) => [r.by, Number(r.n)]));
  const vars = { ready: String(ready.length), ready_total: rupeesText(readyPaise), waiting: String(waiting.length), waiting_total: rupeesText(waitingPaise) };
  let sent = 0;
  for (const id of await activeWithRole(pool, "sponsor")) {
    const toConfirm = total - (own.get(id) ?? 0);
    if (ready.length === 0 && waiting.length === 0 && toConfirm === 0) continue;
    if (await notify(pool, { personId: id, template: "sponsor.daily_digest", vars: { ...vars, to_confirm: String(toConfirm) }, dedupeKey: `sponsor.daily_digest:${istDate(now)}` }, now)) sent++;
  }
  return { sent };
}

/** Daily: tells every sponsor when the pool is low (once a day at most). */
export async function alertIfPoolLow(pool: Pool, now = new Date()): Promise<PoolCheck & { alerted: number }> {
  return withTransaction(pool, async (db) => {
    const c = await checkPool(db, now);
    const alerted = c.low
      ? await notifyRole(db, "sponsor", { template: "pool.low", vars: { available: rupeesText(c.availablePaise), threshold: rupeesText(c.thresholdPaise), waiting: c.waiting }, dedupeKey: `pool.low:${istDate(now)}` }, now)
      : 0;
    return { ...c, alerted };
  });
}
