import type { Db } from "./db-types";
import { DomainError } from "./domain-error";
import { uniqueViolation } from "./pg-errors";

/**
 * The double-entry ledger (issue #58, plan section 6). Every movement of money is one transaction of two or
 * more entries that sum to zero, in whole paise (positive = debit, negative = credit). Nothing is edited: a
 * mistake is undone by `reverse`, a new transaction pointing at the old one.
 *
 * Accounts are buckets of the fund's money (db/migrations/0030_ledger.sql explains each). The POOL, the money
 * free to pay claims, is the trust_bank bucket; the money really in the bank is trust_bank + reserved. Balances
 * are kept by the database from the entries and never typed in, and the database refuses any movement that
 * would take a bucket below zero, so two approvals at the same moment cannot overdraw the pool.
 *
 * Call these inside the caller's transaction, together with the record the money belongs to.
 */
export const LEDGER_ACCOUNTS = [
  "sponsor_funds", "donations_unconfirmed", "trust_bank", "reserved", "payments_unconfirmed",
  "paid_to_students", "student_receivable", "bank_charges", "write_off_expense", "returns_unconfirmed",
] as const;
export type Account = (typeof LEDGER_ACCOUNTS)[number];
/** sponsor_funds is the only credit account: it is where all money comes from. */
export const CREDIT_ACCOUNTS: readonly Account[] = ["sponsor_funds"];

export class LedgerError extends DomainError {
  constructor(code: "invalid_amount" | "unbalanced" | "insufficient_funds" | "unknown_transaction" | "already_reversed", message: string) {
    super(code, message, code === "insufficient_funds" || code === "already_reversed" ? 409 : code === "unknown_transaction" ? 404 : 400);
  }
}

export interface Line { account: Account; amountPaise: number }
export interface PostInput {
  kind: string;
  lines: readonly Line[];
  ref?: string | null;
  sourceType?: string | null;
  sourceId?: string | null;
  memo?: string | null;
  /** The person who caused it; null for the system (statement matching, expiry jobs). */
  createdBy: string | null;
}

const isPaise = (n: number) => Number.isSafeInteger(n) && n !== 0;

/** Checks a set of lines before anything is written, so a mistake in code fails with a clear message. */
export function checkLines(lines: readonly Line[]): void {
  if (lines.length < 2) throw new LedgerError("unbalanced", "A movement needs at least two entries");
  for (const l of lines) {
    if (!LEDGER_ACCOUNTS.includes(l.account)) throw new LedgerError("unbalanced", `Unknown account ${l.account}`);
    if (!isPaise(l.amountPaise)) throw new LedgerError("invalid_amount", "Amounts are whole paise and never zero");
  }
  if (lines.reduce((s, l) => s + l.amountPaise, 0) !== 0) throw new LedgerError("unbalanced", "Entries must sum to zero");
}

/** True when a database error is the balance-sign check: some bucket would have gone below zero. */
const isOverdraw = (e: unknown) => (e as { code?: string; constraint?: string }).code === "23514" && (e as { constraint?: string }).constraint === "ledger_balance_sign";

/** Posts one movement and returns its transaction id. */
export async function post(db: Db, p: PostInput, now = new Date()): Promise<string> {
  checkLines(p.lines);
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO ledger_transactions (kind, ref, source_type, source_id, memo, created_by, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [p.kind, p.ref ?? null, p.sourceType ?? null, p.sourceId ?? null, p.memo ?? null, p.createdBy, now],
  );
  const id = rows[0]!.id;
  await insertEntries(db, id, p.lines);
  return id;
}

async function insertEntries(db: Db, transactionId: string, lines: readonly Line[]): Promise<void> {
  try {
    await db.query(
      "INSERT INTO ledger_entries (transaction_id, account, amount_paise) SELECT $1, a, m FROM unnest($2::text[], $3::bigint[]) AS u(a, m)",
      [transactionId, lines.map((l) => l.account), lines.map((l) => l.amountPaise)],
    );
  } catch (e) {
    if (isOverdraw(e)) throw new LedgerError("insufficient_funds", "Not enough money in the fund for this");
    throw e;
  }
}

/** The common case: `amountPaise` moves from one bucket to another. */
export function move(db: Db, p: Omit<PostInput, "lines"> & { from: Account; to: Account; amountPaise: number }, now = new Date()): Promise<string> {
  if (!Number.isSafeInteger(p.amountPaise) || p.amountPaise <= 0) throw new LedgerError("invalid_amount", "The amount must be a positive whole number of paise");
  const { from, to, amountPaise, ...rest } = p;
  return post(db, { ...rest, lines: [{ account: to, amountPaise }, { account: from, amountPaise: -amountPaise }] }, now);
}

/** Undoes a transaction with its mirror image. A transaction can be reversed only once. */
export async function reverse(db: Db, p: { transactionId: string; kind: string; createdBy: string | null; memo?: string | null }, now = new Date()): Promise<string> {
  const tx = (await db.query<{ ref: string | null; source_type: string | null; source_id: string | null }>(
    "SELECT ref, source_type, source_id FROM ledger_transactions WHERE id = $1", [p.transactionId],
  )).rows[0];
  if (!tx) throw new LedgerError("unknown_transaction", "Unknown ledger transaction");
  const lines = (await db.query<{ account: Account; amount_paise: string }>(
    "SELECT account, amount_paise FROM ledger_entries WHERE transaction_id = $1", [p.transactionId],
  )).rows.map((r) => ({ account: r.account, amountPaise: -Number(r.amount_paise) }));
  checkLines(lines);
  let id: string;
  try {
    id = (await db.query<{ id: string }>(
      `INSERT INTO ledger_transactions (kind, ref, source_type, source_id, memo, reverses, created_by, created_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [p.kind, tx.ref, tx.source_type, tx.source_id, p.memo ?? null, p.transactionId, p.createdBy, now],
    )).rows[0]!.id;
  } catch (e) {
    if (uniqueViolation(e) === "ledger_transactions_reversed_once") throw new LedgerError("already_reversed", "This movement was already reversed");
    throw e;
  }
  await insertEntries(db, id, lines);
  return id;
}

export type Balances = Record<Account, number>;

/** Current balance of every account, as the fund sees it (sponsor_funds is shown as a positive total). */
export async function balances(db: Db): Promise<Balances> {
  const { rows } = await db.query<{ code: Account; balance_paise: string }>("SELECT code, balance_paise FROM ledger_accounts");
  const out = Object.fromEntries(LEDGER_ACCOUNTS.map((a) => [a, 0])) as Balances;
  for (const r of rows) out[r.code] = Number(r.balance_paise);
  return out;
}

export interface PoolSummary {
  /** Free to pay claims (the pool). */
  availablePaise: number;
  /** Set aside for approved claims. */
  reservedPaise: number;
  /** Recorded donations not yet confirmed: NOT in the pool. */
  donationsUnconfirmedPaise: number;
  /** Paid out, waiting for confirmation. */
  paymentsUnconfirmedPaise: number;
  /** What the trust bank account should hold, for reconciliation: available + reserved. */
  expectedBankPaise: number;
}

export async function poolSummary(db: Db): Promise<PoolSummary> {
  const b = await balances(db);
  return {
    availablePaise: b.trust_bank,
    reservedPaise: b.reserved,
    donationsUnconfirmedPaise: b.donations_unconfirmed,
    paymentsUnconfirmedPaise: b.payments_unconfirmed,
    expectedBankPaise: b.trust_bank + b.reserved,
  };
}

/**
 * Sets money aside for an approved claim, if the pool has it. The pool row is locked for the rest of the
 * caller's transaction, so a second reservation at the same moment waits and then sees the reduced pool.
 * Returns ok: false (nothing posted) when there is not enough, so the caller can queue the claim.
 */
export async function reserve(
  db: Db, p: { amountPaise: number; sourceType: string; sourceId: string; ref?: string | null; createdBy: string | null; memo?: string | null }, now = new Date(),
): Promise<{ ok: true; transactionId: string } | { ok: false; availablePaise: number }> {
  if (!Number.isSafeInteger(p.amountPaise) || p.amountPaise <= 0) throw new LedgerError("invalid_amount", "The amount must be a positive whole number of paise");
  const available = Number((await db.query<{ balance_paise: string }>(
    "SELECT balance_paise FROM ledger_accounts WHERE code = 'trust_bank' FOR UPDATE",
  )).rows[0]!.balance_paise);
  if (available < p.amountPaise) return { ok: false, availablePaise: available };
  const { amountPaise, ...rest } = p;
  return { ok: true, transactionId: await move(db, { ...rest, kind: "reserve", from: "trust_bank", to: "reserved", amountPaise }, now) };
}

/** Puts reserved money back in the pool (claim expired, cancelled or reduced). */
export function release(db: Db, p: { amountPaise: number; sourceType: string; sourceId: string; ref?: string | null; createdBy: string | null; memo?: string | null }, now = new Date()): Promise<string> {
  const { amountPaise, ...rest } = p;
  return move(db, { ...rest, kind: "release", from: "reserved", to: "trust_bank", amountPaise }, now);
}

/** Net amount that the transactions for one record (a donation, a claim...) left in each account. */
export async function sourceBalances(db: Db, sourceType: string, sourceId: string): Promise<Partial<Balances>> {
  const { rows } = await db.query<{ account: Account; total: string }>(
    `SELECT e.account, sum(e.amount_paise) AS total FROM ledger_entries e JOIN ledger_transactions t ON t.id = e.transaction_id
     WHERE t.source_type = $1 AND t.source_id = $2 GROUP BY e.account HAVING sum(e.amount_paise) <> 0`, [sourceType, sourceId],
  );
  return Object.fromEntries(rows.map((r) => [r.account, Number(r.total)]));
}

/** The money set aside for a claim and not yet paid: what its payment will be. */
export const reservedFor = async (db: Db, claimId: string): Promise<number> => (await sourceBalances(db, "claim", claimId)).reserved ?? 0;

export type LedgerCheck = { ok: true; transactions: number } | { ok: false; problems: string[] };

/** Recomputes every balance from the entries and checks every transaction sums to zero. */
export async function verifyLedger(db: Db): Promise<LedgerCheck> {
  const problems: string[] = [];
  const drift = await db.query<{ code: string; stored: string; computed: string }>(
    `SELECT a.code, a.balance_paise AS stored, COALESCE(sum(e.amount_paise), 0) AS computed
       FROM ledger_accounts a LEFT JOIN ledger_entries e ON e.account = a.code
      GROUP BY a.code, a.balance_paise HAVING a.balance_paise <> COALESCE(sum(e.amount_paise), 0)`,
  );
  for (const r of drift.rows) problems.push(`${r.code}: stored ${r.stored}, entries say ${r.computed}`);
  const unbalanced = await db.query<{ id: string; total: string; n: string }>(
    `SELECT t.id, COALESCE(sum(e.amount_paise), 0) AS total, count(e.id) AS n
       FROM ledger_transactions t LEFT JOIN ledger_entries e ON e.transaction_id = t.id
      GROUP BY t.id HAVING COALESCE(sum(e.amount_paise), 0) <> 0 OR count(e.id) < 2`,
  );
  for (const r of unbalanced.rows) problems.push(`transaction ${r.id}: sum ${r.total} over ${r.n} entries`);
  if (problems.length > 0) return { ok: false, problems };
  const n = Number((await db.query<{ n: string }>("SELECT count(*) AS n FROM ledger_transactions")).rows[0]!.n);
  return { ok: true, transactions: n };
}
