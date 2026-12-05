import type { Pool } from "pg";
import { getClaim, transition } from "./claims";
import type { Actor, Claim } from "./claims";
import { getKeys } from "./crypto";
import type { Keys } from "./crypto";
import type { Db } from "./db-types";
import { DomainError } from "./domain-error";
import { poolSummary, reserve } from "./ledger";
import { ADVISORY_LOCKS } from "./locks";
import { rupeesText } from "./money";
import { notifyRole } from "./notifications";
import { currentRuleSet, ruleSetVersion } from "./settings";
import { DAY_MS, istDate } from "./time";
import { withTransaction } from "./tx";

/**
 * Reservation and the waiting-for-funds queue (issue #61, plan v0 section 6).
 *
 * When a claim is approved, its amount is set aside in the ledger (trust_bank → reserved) and it becomes READY TO
 * PAY; if the pool cannot cover it, or claims ahead of it are already waiting, it goes to WAITING FOR FUNDS (which
 * expires after 60 days, see the claim clocks). Whenever money arrives the queue is served in order: Emergency
 * claims first, then the oldest approval. The queue is strict: a claim never jumps ahead of an earlier one because
 * it is smaller. Money set aside goes back to the pool when the claim is cancelled or expires (claims.ts).
 *
 * One lock (below) serialises every reservation decision, so the order holds even with many sponsors and
 * approvers at once; the ledger separately refuses to overdraw the pool.
 */

export class FundsError extends DomainError {
  constructor(code: "not_approved", message: string) {
    super(code, message, 409);
  }
}

/** What is paid now: the approved amount, or the first part of a staged (course) claim. */
export async function amountDueNow(db: Db, c: Claim): Promise<number> {
  const amount = c.amountApprovedPaise ?? c.amountRequestedPaise;
  if (amount === null) throw new Error(`claim ${c.ref} has no amount`);
  if (c.claimType !== "staged") return amount;
  const pct = (await ruleSetVersion(db, c.ruleVersion))!.values.course_first_part_pct;
  return Math.floor((amount * pct) / 100);
}

interface QueueRow { id: string; ref: string; emergency: boolean; approved_at: Date }

/**
 * Claims in one status in the order money goes to them: Emergency first, then the oldest approval. The one
 * definition of payment order, used by the queue here and by the ready-to-pay list.
 */
export async function inPaymentOrder(db: Db, status: "waiting_for_funds" | "ready_to_pay"): Promise<QueueRow[]> {
  return (await db.query<QueueRow>(
    `SELECT c.id, c.ref, v.emergency,
            (SELECT min(e.occurred_at) FROM claim_events e WHERE e.claim_id = c.id AND e.to_status IN ('approved', 'auto_approved')) AS approved_at
       FROM claims c JOIN category_versions v ON v.id = c.category_version_id
      WHERE c.status = $1
      ORDER BY v.emergency DESC, approved_at, c.ref`, [status],
  )).rows;
}
const waitingInOrder = (db: Db) => inPaymentOrder(db, "waiting_for_funds");

async function setAside(db: Db, c: Claim, actor: Actor, now: Date, keys: Keys): Promise<boolean> {
  const r = await reserve(db, { amountPaise: await amountDueNow(db, c), sourceType: "claim", sourceId: c.id, ref: c.ref, createdBy: actor.kind === "system" ? null : actor.personId }, now);
  if (!r.ok) return false;
  await transition(db, { claimId: c.id, to: "ready_to_pay", actor: { kind: "system" }, reason: "money set aside" }, now, keys);
  return true;
}

/**
 * Call in the same transaction that approves a claim (approved or auto-approved). Sets the money aside and makes
 * the claim READY TO PAY, or puts it in the queue. Returns where it went.
 */
export async function fundApprovedClaim(db: Db, p: { claimId: string; actor: Actor }, now = new Date(), keys: Keys = getKeys()): Promise<"ready_to_pay" | "waiting_for_funds"> {
  await db.query("SELECT pg_advisory_xact_lock($1)", [ADVISORY_LOCKS.fundsQueue]);
  const c = await getClaim(db, p.claimId, { lock: true });
  if (!c || (c.status !== "approved" && c.status !== "auto_approved")) throw new FundsError("not_approved", "Only an approved claim can be funded");
  const emergency = (await db.query<{ emergency: boolean }>("SELECT emergency FROM category_versions WHERE id = $1", [c.categoryVersionId])).rows[0]!.emergency;
  // Claims already waiting come first (an Emergency only waits behind other Emergencies).
  const ahead = (await waitingInOrder(db)).some((w) => w.emergency || !emergency);
  if (!ahead && await setAside(db, c, p.actor, now, keys)) return "ready_to_pay";
  await transition(db, { claimId: c.id, to: "waiting_for_funds", actor: { kind: "system" }, reason: ahead ? "other claims are waiting for funds" : "not enough money in the fund" }, now, keys);
  return "waiting_for_funds";
}

export interface QueueReport { funded: string[]; stillWaiting: number }

/** Pays out of the queue in order until the next claim does not fit. Safe to run any time, and twice. */
export async function processFundsQueue(pool: Pool, now = new Date(), keys: Keys = getKeys()): Promise<QueueReport> {
  return withTransaction(pool, async (db) => {
    await db.query("SELECT pg_advisory_xact_lock($1)", [ADVISORY_LOCKS.fundsQueue]);
    const queue = await waitingInOrder(db);
    const funded: string[] = [];
    for (const w of queue) {
      const c = (await getClaim(db, w.id, { lock: true }))!;
      if (!(await setAside(db, c, { kind: "system" }, now, keys))) break; // strict order: nobody jumps the queue
      funded.push(w.ref);
    }
    return { funded, stillWaiting: queue.length - funded.length };
  });
}

/** Sponsors' view of the queue, in payment order. */
export async function fundsQueue(db: Db): Promise<{ position: number; claimId: string; ref: string; emergency: boolean; approvedAt: Date; amountPaise: number }[]> {
  const out = [];
  let position = 1;
  for (const w of await waitingInOrder(db)) {
    out.push({ position: position++, claimId: w.id, ref: w.ref, emergency: w.emergency, approvedAt: w.approved_at, amountPaise: await amountDueNow(db, (await getClaim(db, w.id))!) });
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
      WHERE e.account = 'payments_unconfirmed' AND e.amount_paise > 0 AND t.reverses IS NULL AND t.created_at > $1`,
    [new Date(now.getTime() - AVERAGE_WINDOW_DAYS * DAY_MS)],
  )).rows[0]!.total ?? 0);
  const twoWeeks = Math.round((paid * 14) / AVERAGE_WINDOW_DAYS);
  const thresholdPaise = Math.max(rules.low_pool_alert_paise, twoWeeks);
  const waiting = Number((await db.query<{ n: string }>("SELECT count(*) AS n FROM claims WHERE status = 'waiting_for_funds'")).rows[0]!.n);
  return { availablePaise, thresholdPaise, twoWeeksOfPaymentsPaise: twoWeeks, low: availablePaise < thresholdPaise, waiting };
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
