import { createHash } from "node:crypto";
import type { Pool } from "pg";
import { appendAudit } from "./audit";
import { getKeys } from "./crypto";
import type { Keys } from "./crypto";
import type { Db } from "./db-types";
import { DomainError } from "./domain-error";
import { confirmDonationFromStatement } from "./donations";
import { move, poolSummary } from "./ledger";
import { ADVISORY_LOCKS } from "./locks";
import { rupeesText } from "./money";
import { notifyRole } from "./notifications";
import { approveResume, currentPause, openPause } from "./payment-safety";
import { markReturned } from "./payment-returns";
import { confirmPaymentFromStatement, normaliseUtr, utrProblem } from "./payments";
import { confirmReturnFromStatement } from "./student-returns";
import { recordFromStatement } from "./payment-batches";
import { uniqueViolation } from "./pg-errors";
import type { RequestCtx } from "./request-context";
import { auditCtx } from "./request-context";
import { MAX_STATEMENT_BYTES, StatementFormatError, candidateReferences, parseStatement } from "./statement-csv";
import type { StatementLine } from "./statement-csv";
import { withTransaction } from "./tx";

/**
 * Bank statement import, matching and reconciliation (issue #64, plan v0 section 6, S1 #3 and #5).
 *
 * - A sponsor uploads the trust account's CSV (weekly by default). Lines already imported from an earlier,
 *   overlapping file are skipped; the same file twice is refused.
 * - Each line is matched by reference (UTR, cheque number: anything in the reference column or the narration) and
 *   exact amount, within 2 days: a debit to a recorded payment (it becomes CONFIRMED), a credit to a recorded
 *   donation (CONFIRMED), or a credit carrying a payment's UTR to that payment coming back (RETURNED, #65). Lines
 *   left unmatched from earlier files are tried again each time.
 * - Unmatched debit (money left but nothing in the app) → every sponsor is alerted. Unmatched credit → shown as
 *   "record this donation". A typo'd UTR is corrected by the payer (audited) and the line then matches. Bank charges
 *   and interest are marked by a sponsor and enter the ledger.
 * - Reconciliation: the statement's closing balance must equal what the ledger says the bank holds, allowing for
 *   payments and donations the statement does not show yet. A difference pauses payments until two sponsors sign it
 *   off (the signed-off difference is then accepted until it changes).
 */
export class StatementError extends DomainError {
  constructor(code: "invalid" | "duplicate_file" | "not_found" | "already_matched" | "wrong_direction" | "not_yours" | "not_unconfirmed" | "duplicate_utr", message: string, extra: Record<string, unknown> = {}) {
    super(code, message, { invalid: 400, duplicate_file: 409, not_found: 404, already_matched: 409, wrong_direction: 400, not_yours: 403, not_unconfirmed: 409, duplicate_utr: 409 }[code], extra);
  }
}

/** A statement date is within this many days of the date the payment or donation was recorded with. */
export const MATCH_WINDOW_DAYS = 2;

interface LineRow { id: string; txn_date: string; direction: "debit" | "credit"; amount_paise: string; reference: string; narration: string }
type Matched = "payment" | "donation" | "payment_return" | "refund" | "student_return" | null;

/** Tries one unmatched line against the app's records, in the caller's transaction. */
async function matchLine(db: Db, l: LineRow, now: Date, keys: Keys): Promise<Matched> {
  const refs = candidateReferences(l);
  if (refs.length === 0) return null;
  const amount = Number(l.amount_paise);
  const within = `abs($3::date - %s) <= ${MATCH_WINDOW_DAYS}`;
  const done = async (type: Exclude<Matched, null>, id: string) => {
    await db.query("UPDATE bank_statement_lines SET matched_type = $2, matched_id = $3, matched_at = $4 WHERE id = $1", [l.id, type, id, now]);
    return type;
  };
  if (l.direction === "debit") {
    const p = (await db.query<{ id: string; status: string }>(
      `SELECT id, status FROM payments WHERE utr = ANY($1) AND amount_paise = $2 AND statement_line_id IS NULL AND ${within.replace("%s", "paid_on")}
        ORDER BY recorded_at LIMIT 1 FOR UPDATE`, [refs.map(normaliseUtr), amount, l.txn_date],
    )).rows[0];
    if (!p) {
      // A line of a bank batch file (#68): the payment is recorded with the bank's UTR and confirmed.
      const batchPayment = await recordFromStatement(db, { ...l, candidates: refs }, now, keys);
      if (batchPayment) return done("payment", batchPayment);
      // A refund paid back to a donor (#69).
      const f = (await db.query<{ id: string }>(
        `SELECT id FROM refunds WHERE utr = ANY($1) AND amount_paise = $2 AND status = 'paid' AND statement_line_id IS NULL AND ${within.replace("%s", "paid_on")}
          ORDER BY paid_at LIMIT 1 FOR UPDATE`, [refs.map(normaliseUtr), amount, l.txn_date],
      )).rows[0];
      if (!f) return null;
      await db.query("UPDATE refunds SET statement_line_id = $2 WHERE id = $1", [f.id, l.id]);
      return done("refund", f.id);
    }
    if (p.status === "unconfirmed") await confirmPaymentFromStatement(db, { paymentId: p.id, statementLineId: l.id }, now, keys);
    else await db.query("UPDATE payments SET statement_line_id = $2 WHERE id = $1", [p.id, l.id]); // confirmed by a person, or returned since
    return done("payment", p.id);
  }
  const d = (await db.query<{ id: string; status: string }>(
    `SELECT id, status FROM donations WHERE bank_reference = ANY($1) AND amount_paise = $2 AND status IN ('unconfirmed', 'confirmed') AND statement_line_id IS NULL
        AND ${within.replace("%s", "received_on")} ORDER BY recorded_at LIMIT 1 FOR UPDATE`, [refs, amount, l.txn_date],
  )).rows[0];
  if (d) {
    if (d.status === "unconfirmed") await confirmDonationFromStatement(db, { id: d.id, statementLineId: l.id }, now, keys);
    else await db.query("UPDATE donations SET statement_line_id = $2 WHERE id = $1", [d.id, l.id]);
    return done("donation", d.id);
  }
  // A student paying money back (#69).
  const sr = (await db.query<{ id: string; status: string }>(
    `SELECT id, status FROM student_returns WHERE utr = ANY($1) AND amount_paise = $2 AND status IN ('unconfirmed', 'confirmed') AND statement_line_id IS NULL
        AND ${within.replace("%s", "paid_on")} ORDER BY recorded_at LIMIT 1 FOR UPDATE`, [refs.map(normaliseUtr), amount, l.txn_date],
  )).rows[0];
  if (sr) {
    if (sr.status === "unconfirmed") await confirmReturnFromStatement(db, { id: sr.id, statementLineId: l.id }, now, keys);
    else await db.query("UPDATE student_returns SET statement_line_id = $2 WHERE id = $1", [sr.id, l.id]);
    return done("student_return", sr.id);
  }
  // Money coming back carries the payment's UTR: the payment was returned by the bank.
  const r = (await db.query<{ id: string; status: string }>(
    `SELECT id, status FROM payments WHERE utr = ANY($1) AND amount_paise = $2 AND return_statement_line_id IS NULL AND paid_on <= $3::date
      ORDER BY recorded_at DESC LIMIT 1 FOR UPDATE`, [refs.map(normaliseUtr), amount, l.txn_date],
  )).rows[0];
  if (!r) return null;
  if (r.status !== "returned") {
    await markReturned(db, { paymentId: r.id, returnedBy: null, reason: `returned by the bank (statement): ${l.narration || l.reference}`.slice(0, 500), returnedOn: l.txn_date }, {}, now, keys);
  }
  await db.query("UPDATE payments SET return_statement_line_id = $2 WHERE id = $1", [r.id, l.id]);
  return done("payment_return", r.id);
}

/** Tries every unmatched line again (after an import, a corrected UTR or a newly recorded donation). */
export async function rematch(db: Db, now = new Date(), keys: Keys = getKeys()): Promise<number> {
  const { rows } = await db.query<LineRow>(
    "SELECT id, to_char(txn_date, 'YYYY-MM-DD') AS txn_date, direction, amount_paise, reference, narration FROM bank_statement_lines WHERE matched_type = 'unmatched' ORDER BY txn_date, line_no FOR UPDATE",
  );
  let matched = 0;
  for (const l of rows) {
    // One line that cannot be recorded (a UTR already used, a ledger refusal) stays unmatched for the sponsors to
    // look at; it never stops the rest of the statement.
    await db.query("SAVEPOINT statement_line");
    try {
      if (await matchLine(db, l, now, keys)) matched++;
      await db.query("RELEASE SAVEPOINT statement_line");
    } catch (e) {
      if (!(e instanceof DomainError)) throw e;
      await db.query("ROLLBACK TO SAVEPOINT statement_line");
      console.warn(`statement line ${l.id} left unmatched: ${e.code} ${e.message}`);
    }
  }
  return matched;
}

export interface Reconciliation {
  closingBalancePaise: number; expectedBalancePaise: number; differencePaise: number; acceptedDifferencePaise: number; ok: boolean;
  /** How the expected figure is made up, for the sponsors' screen. */
  parts: {
    ledgerBankPaise: number; paymentsNotOnStatementPaise: number; returnsNotOnStatementPaise: number; donationsNotOnStatementPaise: number;
    refundsNotOnStatementPaise: number; studentReturnsNotOnStatementPaise: number; unmatchedCreditsPaise: number;
  };
}

/**
 * Compares the latest statement's closing balance with the ledger. The ledger's bank figure (pool + set aside) counts
 * every recorded payment as gone and every confirmed donation as in, so it is adjusted for those the statement does
 * not show yet: payments not yet debited are still in the bank, returns recorded but not yet credited are not, and
 * donations and student returns confirmed by a person but not yet on a statement are not, and refunds paid but not
 * yet debited still are. Money that arrived with nothing recorded
 * (an unmatched credit) is counted as the bank's: it is listed as "record this donation", and does not pause payments.
 * Money that left with nothing recorded (an unmatched debit) is a difference, and does.
 */
export async function reconcile(db: Db, opts: { save?: boolean } = { save: true }): Promise<(Reconciliation & { importId: string }) | null> {
  const imp = (await db.query<{ id: string; closing_balance_paise: string; accepted_difference_paise: string | null }>(
    "SELECT id, closing_balance_paise, accepted_difference_paise FROM bank_statement_imports ORDER BY period_to DESC, uploaded_at DESC LIMIT 1",
  )).rows[0];
  if (!imp) return null;
  const { expectedBalancePaise, parts } = await expectedStatementBalance(db);
  const closingBalancePaise = Number(imp.closing_balance_paise);
  const differencePaise = closingBalancePaise - expectedBalancePaise;
  const acceptedDifferencePaise = Number(imp.accepted_difference_paise ?? 0);
  if (opts.save !== false) await db.query("UPDATE bank_statement_imports SET expected_balance_paise = $2, difference_paise = $3 WHERE id = $1", [imp.id, expectedBalancePaise, differencePaise]);
  return {
    importId: imp.id, closingBalancePaise, expectedBalancePaise, differencePaise, acceptedDifferencePaise, ok: differencePaise === acceptedDifferencePaise,
    parts,
  };
}

/** What a statement taken now should show as its balance, according to the app (see reconcile). */
export async function expectedStatementBalance(db: Db): Promise<{ expectedBalancePaise: number; parts: Reconciliation["parts"] }> {
  const sum = async (sql: string) => Number((await db.query<{ s: string | null }>(sql)).rows[0]!.s ?? 0);
  const ledgerBankPaise = (await poolSummary(db)).expectedBankPaise;
  const paymentsNotOnStatementPaise = await sum("SELECT sum(amount_paise) AS s FROM payments WHERE status <> 'returned' AND statement_line_id IS NULL");
  const returnsNotOnStatementPaise = await sum("SELECT sum(amount_paise) AS s FROM payments WHERE status = 'returned' AND statement_line_id IS NOT NULL AND return_statement_line_id IS NULL");
  const donationsNotOnStatementPaise = await sum("SELECT sum(amount_paise) AS s FROM donations WHERE status = 'confirmed' AND statement_line_id IS NULL");
  const refundsNotOnStatementPaise = await sum("SELECT sum(amount_paise) AS s FROM refunds WHERE status = 'paid' AND statement_line_id IS NULL");
  const studentReturnsNotOnStatementPaise = await sum("SELECT sum(amount_paise) AS s FROM student_returns WHERE status = 'confirmed' AND statement_line_id IS NULL");
  const unmatchedCreditsPaise = await sum("SELECT sum(amount_paise) AS s FROM bank_statement_lines WHERE matched_type = 'unmatched' AND direction = 'credit'");
  return {
    expectedBalancePaise: ledgerBankPaise + paymentsNotOnStatementPaise - returnsNotOnStatementPaise - donationsNotOnStatementPaise
      + refundsNotOnStatementPaise - studentReturnsNotOnStatementPaise + unmatchedCreditsPaise,
    parts: { ledgerBankPaise, paymentsNotOnStatementPaise, returnsNotOnStatementPaise, donationsNotOnStatementPaise, refundsNotOnStatementPaise, studentReturnsNotOnStatementPaise, unmatchedCreditsPaise },
  };
}

/** After any change: match again, reconcile, pause on a difference, and alert sponsors about new unmatched debits. */
async function settle(db: Db, now: Date, keys: Keys): Promise<{ matched: number; reconciliation: Reconciliation | null }> {
  const matched = await rematch(db, now, keys);
  const reconciliation = await reconcile(db);
  if (reconciliation && !reconciliation.ok) {
    const by = rupeesText(Math.abs(reconciliation.differencePaise - reconciliation.acceptedDifferencePaise));
    await openPause(db, { kind: "reconciliation", reason: `The bank statement and the ledger differ by Rs ${by}`, pausedBy: null }, {}, now, keys);
  }
  const debits = await db.query<{ id: string; txn_date: string; amount_paise: string; reference: string; narration: string }>(
    "SELECT id, to_char(txn_date, 'YYYY-MM-DD') AS txn_date, amount_paise, reference, narration FROM bank_statement_lines WHERE matched_type = 'unmatched' AND direction = 'debit'",
  );
  for (const d of debits.rows) {
    await notifyRole(db, "sponsor", { template: "statement.unmatched_debit", vars: { date: d.txn_date, amount: rupeesText(Number(d.amount_paise)), reference: (d.reference || d.narration).slice(0, 60) }, dedupeKey: `statement.unmatched_debit:${d.id}` }, now);
  }
  return { matched, reconciliation };
}

/** Runs `settle` in its own transaction, under the statement lock (for changes made elsewhere, such as a new donation). */
export const settleStatements = (pool: Pool, now = new Date(), keys: Keys = getKeys()) =>
  withTransaction(pool, async (db) => {
    await db.query("SELECT pg_advisory_xact_lock($1)", [ADVISORY_LOCKS.statements]);
    return settle(db, now, keys);
  });

export interface ImportResult { importId: string; linesTotal: number; linesNew: number; matched: number; unmatchedDebits: number; unmatchedCredits: number; reconciliation: Reconciliation | null }

const lineFingerprint = (l: StatementLine) => createHash("sha256").update([l.date, l.direction, l.amountPaise, l.reference, l.narration, l.balancePaise].join("\u0000")).digest("hex");

/** A sponsor uploads a statement CSV. */
export async function importStatement(pool: Pool, p: { file: Buffer; uploadedBy: string }, ctx: RequestCtx = {}, now = new Date(), keys: Keys = getKeys()): Promise<ImportResult> {
  if (p.file.length === 0 || p.file.length > MAX_STATEMENT_BYTES) throw new StatementError("invalid", "Upload the CSV from net banking (up to 2 MB)");
  let parsed;
  try { parsed = parseStatement(p.file.toString("utf8")); } catch (e) {
    if (e instanceof StatementFormatError) throw new StatementError("invalid", "The statement could not be read", { problems: e.problems });
    throw e;
  }
  const sha = createHash("sha256").update(p.file).digest("hex");
  return withTransaction(pool, async (db) => {
    await db.query("SELECT pg_advisory_xact_lock($1)", [ADVISORY_LOCKS.statements]); // one import at a time
    const prev = (await db.query<{ accepted_difference_paise: string | null }>("SELECT accepted_difference_paise FROM bank_statement_imports ORDER BY period_to DESC, uploaded_at DESC LIMIT 1")).rows[0];
    let importId: string;
    try {
      importId = (await db.query<{ id: string }>(
        `INSERT INTO bank_statement_imports (file_sha256, period_from, period_to, opening_balance_paise, closing_balance_paise, lines_total, lines_new, uploaded_by, uploaded_at, accepted_difference_paise)
         VALUES ($1,$2,$3,$4,$5,$6,0,$7,$8,$9) RETURNING id`,
        [sha, parsed.periodFrom, parsed.periodTo, parsed.openingBalancePaise, parsed.closingBalancePaise, parsed.lines.length, p.uploadedBy, now, prev?.accepted_difference_paise ?? null],
      )).rows[0]!.id;
    } catch (e) {
      if (uniqueViolation(e) === "bank_statement_imports_file_sha256_key") throw new StatementError("duplicate_file", "This statement file was already uploaded");
      throw e;
    }
    let linesNew = 0;
    for (const l of parsed.lines) {
      const r = await db.query(
        `INSERT INTO bank_statement_lines (import_id, line_no, txn_date, direction, amount_paise, reference, narration, balance_paise, fingerprint)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (fingerprint) DO NOTHING`,
        [importId, l.lineNo, l.date, l.direction, l.amountPaise, l.reference, l.narration, l.balancePaise, lineFingerprint(l)],
      );
      linesNew += r.rowCount ?? 0;
    }
    await db.query("UPDATE bank_statement_imports SET lines_new = $2 WHERE id = $1", [importId, linesNew]);
    await appendAudit(db, { actorPersonId: p.uploadedBy, actorRole: "sponsor", action: "statement.imported", entityType: "bank_statement", entityId: importId, reason: `${parsed.periodFrom}..${parsed.periodTo}, ${linesNew} new lines, ${sha}`, ...auditCtx(ctx) }, keys);
    const { matched, reconciliation } = await settle(db, now, keys);
    const left = await db.query<{ direction: string; n: string }>("SELECT direction, count(*) AS n FROM bank_statement_lines WHERE matched_type = 'unmatched' GROUP BY direction");
    const count = (dir: string) => Number(left.rows.find((x) => x.direction === dir)?.n ?? 0);
    return { importId, linesTotal: parsed.lines.length, linesNew, matched, unmatchedDebits: count("debit"), unmatchedCredits: count("credit"), reconciliation };
  });
}

/** A typo'd UTR: the payer corrects it (audited) while the payment is unconfirmed; the statement then matches it. */
export async function correctPaymentUtr(pool: Pool, p: { paymentId: string; correctedBy: string; utr: string; reason: string }, now = new Date(), keys: Keys = getKeys()) {
  const utr = normaliseUtr(p.utr ?? "");
  const reason = p.reason?.trim() ?? "";
  const problem = utrProblem(utr);
  if (problem) throw new StatementError("invalid", problem);
  if (reason.length < 3 || reason.length > 500) throw new StatementError("invalid", "Say what was wrong (3 to 500 characters)");
  return withTransaction(pool, async (db) => {
    await db.query("SELECT pg_advisory_xact_lock($1)", [ADVISORY_LOCKS.statements]);
    const pay = (await db.query<{ utr: string; paid_by: string; status: string; ref: string }>("SELECT utr, paid_by, status, ref FROM payments WHERE id = $1 FOR UPDATE", [p.paymentId])).rows[0];
    if (!pay) throw new StatementError("not_found", "Unknown payment");
    if (pay.paid_by !== p.correctedBy) throw new StatementError("not_yours", "Only the person who recorded the payment can correct its UTR");
    if (pay.status !== "unconfirmed") throw new StatementError("not_unconfirmed", "Only an unconfirmed payment's UTR can be corrected");
    try {
      await db.query("UPDATE payments SET utr = $2 WHERE id = $1", [p.paymentId, utr]);
    } catch (e) {
      if (uniqueViolation(e) === "payments_utr") throw new StatementError("duplicate_utr", "This UTR is already recorded for another payment");
      throw e;
    }
    await appendAudit(db, { actorPersonId: p.correctedBy, actorRole: "sponsor", action: "payment.utr_corrected", entityType: "payment", entityId: p.paymentId, reason: `${pay.ref}: ${pay.utr} → ${utr}: ${reason}` }, keys);
    return settle(db, now, keys);
  });
}

/** An unmatched line that is the bank's own: charges (a debit) or interest (a credit). It enters the ledger. */
export async function markBankLine(pool: Pool, p: { lineId: string; markedBy: string; as: "bank_charge" | "interest"; note: string }, now = new Date(), keys: Keys = getKeys()) {
  const note = p.note?.trim() ?? "";
  if (note.length < 3 || note.length > 500) throw new StatementError("invalid", "Say what the line is (3 to 500 characters)");
  return withTransaction(pool, async (db) => {
    await db.query("SELECT pg_advisory_xact_lock($1)", [ADVISORY_LOCKS.statements]);
    const l = (await db.query<{ direction: string; amount_paise: string; matched_type: string }>("SELECT direction, amount_paise, matched_type FROM bank_statement_lines WHERE id = $1 FOR UPDATE", [p.lineId])).rows[0];
    if (!l) throw new StatementError("not_found", "Unknown statement line");
    if (l.matched_type !== "unmatched") throw new StatementError("already_matched", "This line is already matched");
    if ((p.as === "bank_charge") !== (l.direction === "debit")) throw new StatementError("wrong_direction", p.as === "bank_charge" ? "Bank charges are money going out" : "Interest is money coming in");
    const amountPaise = Number(l.amount_paise);
    await move(db, p.as === "bank_charge"
      ? { kind: "bank.charge", sourceType: "statement_line", sourceId: p.lineId, createdBy: p.markedBy, from: "trust_bank", to: "bank_charges", amountPaise, memo: note }
      : { kind: "bank.interest", sourceType: "statement_line", sourceId: p.lineId, createdBy: p.markedBy, from: "sponsor_funds", to: "trust_bank", amountPaise, memo: note }, now);
    await db.query("UPDATE bank_statement_lines SET matched_type = $2, matched_by = $3, matched_at = $4, note = $5 WHERE id = $1", [p.lineId, p.as, p.markedBy, now, note]);
    await appendAudit(db, { actorPersonId: p.markedBy, actorRole: "sponsor", action: `statement.${p.as}`, entityType: "bank_statement_line", entityId: p.lineId, reason: note }, keys);
    return settle(db, now, keys);
  });
}

/**
 * Two sponsors sign off a reconciliation difference: payments resume and that difference is accepted (until it
 * changes). Wired into the approvals route as the `reconciliation.signoff` request.
 */
export const approveReconciliationSignoff = (pool: Pool, p: { id: string; approvedBy: string }, now = new Date(), keys: Keys = getKeys()) =>
  approveResume(pool, p, now, keys, async (db, action) => {
    const r = await reconcile(db);
    if (!r) return;
    await db.query("UPDATE bank_statement_imports SET accepted_difference_paise = difference_paise, signoff_action_id = $2 WHERE id = $1", [r.importId, action.id]);
    await appendAudit(db, { actorPersonId: p.approvedBy, actorRole: "sponsor", action: "statement.difference_accepted", entityType: "bank_statement", entityId: r.importId, reason: `Rs ${rupeesText(r.differencePaise)}` }, keys);
  });

export interface UnmatchedLine { id: string; date: string; direction: "debit" | "credit"; amountPaise: number; reference: string; narration: string }

/** The sponsors' statement screen: the latest import, its reconciliation, and the lines still to resolve. */
export async function statementOverview(db: Db, now = new Date()) {
  const latest = (await db.query<{ id: string; period_to: string; uploaded_at: Date; closing_balance_paise: string }>(
    "SELECT id, to_char(period_to, 'YYYY-MM-DD') AS period_to, uploaded_at, closing_balance_paise FROM bank_statement_imports ORDER BY period_to DESC, uploaded_at DESC LIMIT 1",
  )).rows[0];
  const unmatched = (await db.query<{ id: string; txn_date: string; direction: "debit" | "credit"; amount_paise: string; reference: string; narration: string }>(
    "SELECT id, to_char(txn_date, 'YYYY-MM-DD') AS txn_date, direction, amount_paise, reference, narration FROM bank_statement_lines WHERE matched_type = 'unmatched' ORDER BY txn_date, line_no",
  )).rows.map((r): UnmatchedLine => ({ id: r.id, date: r.txn_date, direction: r.direction, amountPaise: Number(r.amount_paise), reference: r.reference, narration: r.narration }));
  return {
    latest: latest ? { importId: latest.id, periodTo: latest.period_to, uploadedAt: latest.uploaded_at, daysOld: Math.floor((now.getTime() - new Date(`${latest.period_to}T00:00:00Z`).getTime()) / 86_400_000) } : null,
    reconciliation: await reconcile(db, { save: false }),
    pause: await currentPause(db),
    unmatchedDebits: unmatched.filter((l) => l.direction === "debit"),
    /** Money that arrived with no donation recorded: "record this donation". */
    unmatchedCredits: unmatched.filter((l) => l.direction === "credit"),
  };
}
