import type { Pool } from "pg";
import { tr } from "@/i18n";
import { appendAudit } from "./audit";
import { getKeys } from "./crypto";
import type { Keys } from "./crypto";
import { toCsv } from "./csv";
import type { Db } from "./db-types";
import { DomainError } from "./domain-error";
import type { Account } from "./ledger";
import { academicYearEnd, academicYearLabel, academicYearStart } from "./lifecycle";
import { rupeesText } from "./money";
import { notifyRole } from "./notifications";
import { KeyDestroyedError, displayName, getField } from "./personal-data";
import { reportAccess } from "./report-access";
import type { Role } from "./permissions";
import { currentRuleSet } from "./settings";
export { reportAccess, reportRole } from "./report-access";
import { DAY_MS, IST_OFFSET_MS, istDate, istDayRange } from "./time";

/**
 * Reports (issue #77, plan v0 sections 5, 6 and 13.3). Everything here is read from the records and the ledger; nothing is stored.
 *
 * - Impact: the fund is one pool, so for reporting each donor's money is matched to what the fund paid out first-in, first-out:
 *   the oldest money in pays for the oldest money out. A donor sees what they gave, how much of it reached students, in which
 *   categories and for how many students, and how much is still in the fund: totals and outcomes, never a student's name.
 *   The report ties to the ledger: every donation's ledger movements equal what its records say, the money out to students
 *   equals the student-side ledger accounts, and what was given less what was used equals the money in the bank.
 * - Approvers: each approver's approvals, rejections, approval rate, average approved amount and overrides (approving a claim
 *   the fraud checks flagged), for a period; sponsors get it weekly.
 * - Claims: claims submitted in a period by category, academic year or the students' passing year, and what became of them.
 *   Department comes when student records have one (a later issue).
 *
 * Who sees what follows the matrix row "Full audit log, reports": sponsors and owners see every report; an approver sees only
 * their own row of the approver report; admins see none.
 */

export class ReportError extends DomainError {
  constructor(code: "invalid" | "forbidden", message: string) {
    super(code, message, code === "invalid" ? 400 : 403);
  }
}

// ---------------------------------------------------------------- periods

/** A report period: [from, to) instants, and the India dates it names (to inclusive), for headings and file names. */
export interface Period { from: Date; to: Date; fromDate: string; toDate: string }

/** The longest period one report covers, so a mistyped year cannot ask for a century of rows. */
export const MAX_PERIOD_DAYS = 3 * 366;

/** A period from two India dates (YYYY-MM-DD, both days included). */
export function periodOf(fromDate: string, toDate: string): Period {
  const a = istDayRange(fromDate), b = istDayRange(toDate);
  if (!a || !b) throw new ReportError("invalid", "Dates are YYYY-MM-DD");
  if (b.to <= a.from) throw new ReportError("invalid", "The end date is before the start date");
  if (b.to.getTime() - a.from.getTime() > MAX_PERIOD_DAYS * DAY_MS) throw new ReportError("invalid", `A report covers at most ${MAX_PERIOD_DAYS} days`);
  return { from: a.from, to: b.to, fromDate, toDate };
}

/** The India calendar month "YYYY-MM". */
export function monthPeriod(month: string): Period {
  const m = /^(\d{4})-(0[1-9]|1[0-2])$/.exec(month);
  if (!m) throw new ReportError("invalid", "A month is YYYY-MM");
  const y = Number(m[1]), mo = Number(m[2]) - 1;
  const last = new Date(Date.UTC(y, mo + 1, 0)).toISOString().slice(0, 10);
  return periodOf(`${month}-01`, last);
}

/** The India month containing `now`, as YYYY-MM, and the one before it. */
export const istMonth = (now: Date): string => istDate(now).slice(0, 7);
export function previousIstMonth(now: Date): string {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
}

/** The days an approver report covers when no dates are given, and what the weekly report covers. */
export const APPROVER_REPORT_DAYS = 7;

/** The last `days` whole India days before today. */
export function lastDays(now: Date, days: number): Period {
  const today = istDate(now);
  const end = istDate(new Date(istDayRange(today)!.from.getTime() - 1));
  const start = istDate(new Date(istDayRange(today)!.from.getTime() - days * DAY_MS));
  return periodOf(start, end);
}

/** The academic year so far: from its first day to today. */
export async function academicYearToDate(db: Db, now: Date): Promise<Period> {
  const startMonth = Number((await currentRuleSet(db)).values.academic_year_start_month);
  return periodOf(istDate(academicYearStart(academicYearEnd(now, startMonth), startMonth)), istDate(now));
}

// ---------------------------------------------------------------- first-in, first-out matching

/** Money that came into the pool: a donor's donation (net of refunds), or other money in (bank interest). */
export interface Source { key: string; donorPersonId: string | null; label: string; at: Date; amountPaise: number }
/** Money that left the pool: a claim paid to a student (net of what came back), or bank charges. */
export interface Use { key: string; at: Date; amountPaise: number; claim: { studentPersonId: string; categoryName: string } | null }
export interface Allocation { sourceKey: string; useKey: string; amountPaise: number }

/**
 * Matches uses to sources first-in, first-out: the uses in time order, each paid from the oldest money not yet used. A source
 * or use of zero or less takes no part (a donation refunded in full; a payment that all came back). What no source could pay
 * for is returned as `unfundedPaise` (the pool cannot go below zero, so this is a sign of a gap in the records).
 */
export function matchFifo(sources: readonly Source[], uses: readonly Use[]): { allocations: Allocation[]; unfundedPaise: number } {
  const byTime = <T extends { at: Date; key: string }>(xs: readonly T[]) => [...xs].sort((a, b) => a.at.getTime() - b.at.getTime() || a.key.localeCompare(b.key));
  const queue = byTime(sources.filter((s) => s.amountPaise > 0)).map((s) => ({ key: s.key, left: s.amountPaise }));
  const allocations: Allocation[] = [];
  let i = 0, unfundedPaise = 0;
  for (const u of byTime(uses.filter((x) => x.amountPaise > 0))) {
    let need = u.amountPaise;
    while (need > 0 && i < queue.length) {
      const s = queue[i]!;
      const take = Math.min(need, s.left);
      allocations.push({ sourceKey: s.key, useKey: u.key, amountPaise: take });
      s.left -= take; need -= take;
      if (s.left === 0) i++;
    }
    unfundedPaise += need;
  }
  return { allocations, unfundedPaise };
}

// ---------------------------------------------------------------- impact

/** Where the student-side money sits: paid (confirmed or not), owed back, written off, or a return not yet confirmed. */
export const STUDENT_SIDE: readonly Account[] = ["payments_unconfirmed", "paid_to_students", "student_receivable", "write_off_expense", "returns_unconfirmed"];
/** The money really in the bank. */
const IN_BANK: readonly Account[] = ["trust_bank", "reserved"];
/** Money into the pool that no donor gave, shown under its own name. */
const OTHER_SOURCE_LABELS: Record<string, string> = { "bank.interest": "Bank interest" };

export interface CategoryShare { name: string; amountPaise: number }
export interface DonorImpact {
  /** The donor's person id, or null for money in no donor gave (bank interest). */
  donorPersonId: string | null;
  name: string;
  /** Confirmed donations less refunds, up to the report's end. */
  givenPaise: number;
  /** Of that, what paid students (first-in, first-out). */
  toStudentsPaise: number;
  /** Of that, what paid bank charges. */
  bankChargesPaise: number;
  /** Still in the fund. */
  unusedPaise: number;
  students: number;
  claims: number;
  byCategory: CategoryShare[];
  /** In the report's period. */
  period: { givenPaise: number; toStudentsPaise: number; students: number; claims: number };
}

export interface LedgerTie {
  ties: boolean;
  /** In plain words, each place the report and the ledger disagree. Empty when it ties. */
  problems: string[];
  inBankPaise: number;
  pendingRefundsPaise: number;
  studentSidePaise: number;
  bankChargesPaise: number;
}

export interface ImpactReport {
  period: Period;
  donors: DonorImpact[];
  totals: { givenPaise: number; toStudentsPaise: number; bankChargesPaise: number; unusedPaise: number; students: number; claims: number;
    period: { givenPaise: number; toStudentsPaise: number; students: number; claims: number } };
  /** Recorded donations not yet confirmed at the end of the period: not in the pool, so not matched. */
  unconfirmedPaise: number;
  ledger: LedgerTie;
}

/** A donor's name for the report: "Erased donor" once their data was erased on request. */
async function donorName(db: Db, personId: string, keys: Keys): Promise<string> {
  try {
    return (await getField(db, personId, "donor_name", keys)) ?? `Donor ${personId.slice(0, 8)}`;
  } catch (e) {
    if (e instanceof KeyDestroyedError) return "Erased donor";
    throw e;
  }
}

const n = (v: string | number | null | undefined): number => Number(v ?? 0);

/**
 * The impact report as of the end of `period`, with what happened within it. Everything comes from the ledger up to the end of
 * the period, so a past month's report reads the same later (unless money moved for it afterwards, such as a payment returned).
 */
export async function impactReport(db: Db, period: Period, keys: Keys = getKeys()): Promise<ImpactReport> {
  const end = period.to;
  // Each donation's movements in the pool (confirming, reversing, its refunds), by the donation's own records.
  const donations = (await db.query<{ id: string; ref: string; donor_person_id: string; amount_paise: string; refunded: string; net: string | null; at: Date | null; recorded_at: Date;
    confirmed: boolean; closed: boolean }>(
    `WITH links AS (
       SELECT d.id AS donation_id, 'donation' AS source_type, d.id::text AS source_id FROM donations d
       UNION ALL SELECT r.donation_id, 'refund', r.id::text FROM refunds r)
     SELECT d.id, d.ref, d.donor_person_id, d.amount_paise, d.recorded_at,
            COALESCE(d.confirmed_at < $1, false) AS confirmed,
            COALESCE(d.cancelled_at < $1, false) OR COALESCE(d.reversed_at < $1, false) AS closed,
            (SELECT COALESCE(sum(r.amount_paise), 0) FROM refunds r WHERE r.donation_id = d.id AND r.approved_at < $1) AS refunded,
            m.net, m.at
       FROM donations d
       LEFT JOIN (SELECT l.donation_id, sum(e.amount_paise) AS net, min(t.created_at) FILTER (WHERE t.kind = 'donation.confirm') AS at
                    FROM links l JOIN ledger_transactions t ON t.source_type = l.source_type AND t.source_id = l.source_id
                    JOIN ledger_entries e ON e.transaction_id = t.id AND e.account = 'trust_bank'
                   WHERE t.created_at < $1 GROUP BY l.donation_id) m ON m.donation_id = d.id
      WHERE d.recorded_at < $1`, [end],
  )).rows;
  // Other money into or out of the pool (interest, bank charges, anything else), one row per movement.
  const others = (await db.query<{ id: string; kind: string; at: Date; in_bank: string }>(
    `SELECT t.id, t.kind, t.created_at AS at, sum(e.amount_paise) AS in_bank
       FROM ledger_transactions t JOIN ledger_entries e ON e.transaction_id = t.id AND e.account = ANY($2)
      WHERE t.created_at < $1 AND (t.source_type IS NULL OR t.source_type NOT IN ('donation', 'refund', 'claim'))
      GROUP BY t.id HAVING sum(e.amount_paise) <> 0`, [end, IN_BANK],
  )).rows;
  // What each claim took out of the pool: its student-side movements (payments less returns), from the first payment.
  const claims = (await db.query<{ id: string; student_person_id: string; category: string; net: string; at: Date | null }>(
    `SELECT c.id, c.student_person_id, n.net, n.at,
            (SELECT v.name FROM category_versions v WHERE v.category_id = cv.category_id ORDER BY v.version DESC LIMIT 1) AS category
       FROM (SELECT t.source_id, sum(e.amount_paise) AS net, min(t.created_at) FILTER (WHERE t.kind = 'payment.record') AS at
               FROM ledger_transactions t JOIN ledger_entries e ON e.transaction_id = t.id AND e.account = ANY($2)
              WHERE t.source_type = 'claim' AND t.created_at < $1 GROUP BY t.source_id) n
       JOIN claims c ON c.id::text = n.source_id
       JOIN category_versions cv ON cv.id = c.category_version_id`, [end, STUDENT_SIDE],
  )).rows;
  const balances = (await db.query<{ account: string; sum: string }>(
    `SELECT e.account, sum(e.amount_paise) AS sum FROM ledger_entries e JOIN ledger_transactions t ON t.id = e.transaction_id
      WHERE t.created_at < $1 GROUP BY e.account`, [end],
  )).rows;
  const pendingRefunds = n((await db.query<{ sum: string | null }>(
    `SELECT sum(e.amount_paise) AS sum FROM ledger_entries e JOIN ledger_transactions t ON t.id = e.transaction_id
      WHERE t.source_type = 'refund' AND e.account = 'reserved' AND t.created_at < $1`, [end],
  )).rows[0]!.sum);
  const bal = (a: readonly string[]) => balances.filter((b) => a.includes(b.account)).reduce((s, b) => s + n(b.sum), 0);

  const sources: Source[] = [];
  const problems: string[] = [];
  for (const d of donations) {
    const net = n(d.net);
    // What the records say was in the pool at the end: a confirmed donation less its refunds; nothing for one unconfirmed,
    // cancelled or reversed (each as it stood then).
    const expected = d.confirmed && !d.closed ? n(d.amount_paise) - n(d.refunded) : 0;
    if (net !== expected) problems.push(`Donation ${d.ref}: the ledger shows Rs ${rupeesText(net)} in the pool, its records Rs ${rupeesText(expected)}`);
    if (net !== 0) sources.push({ key: `d:${d.id}`, donorPersonId: d.donor_person_id, label: d.ref, at: d.at ?? d.recorded_at, amountPaise: net });
  }
  const uses: Use[] = [];
  for (const o of others) {
    const v = n(o.in_bank);
    if (v > 0) sources.push({ key: `o:${o.id}`, donorPersonId: null, label: OTHER_SOURCE_LABELS[o.kind] ?? `Other money in (${o.kind})`, at: o.at, amountPaise: v });
    else uses.push({ key: `o:${o.id}`, at: o.at, amountPaise: -v, claim: null });
  }
  for (const c of claims) uses.push({ key: `c:${c.id}`, at: c.at ?? end, amountPaise: n(c.net), claim: { studentPersonId: c.student_person_id, categoryName: c.category } });

  // The ledger tie.
  const inBank = bal(IN_BANK), studentSide = bal(STUDENT_SIDE), bankCharges = bal(["bank_charges"]);
  const claimsOut = claims.reduce((s, c) => s + n(c.net), 0);
  if (claimsOut !== studentSide) problems.push(`Money out to students: the claims add up to Rs ${rupeesText(claimsOut)}, the ledger's student accounts to Rs ${rupeesText(studentSide)}`);
  const given = sources.reduce((s, x) => s + x.amountPaise, 0), used = uses.reduce((s, x) => s + x.amountPaise, 0);
  if (given - used !== inBank - pendingRefunds) problems.push(`Given less used is Rs ${rupeesText(given - used)}, but the bank holds Rs ${rupeesText(inBank - pendingRefunds)} for the fund`);
  const { allocations, unfundedPaise } = matchFifo(sources, uses);
  if (unfundedPaise > 0) problems.push(`Rs ${rupeesText(unfundedPaise)} paid out matches no money in`);

  // Per source: what its money paid for.
  const useOf = new Map(uses.map((u) => [u.key, u]));
  const inPeriod = (at: Date) => at >= period.from && at < period.to;
  type Acc = { donorPersonId: string | null; name: string; given: number; toStudents: number; charges: number; students: Set<string>; claims: Set<string>;
    cats: Map<string, number>; pGiven: number; pToStudents: number; pStudents: Set<string>; pClaims: Set<string> };
  const accs = new Map<string, Acc>();
  const groupOf = (s: Source) => s.donorPersonId ?? `other:${s.label}`;
  const blank = (s: Source, name: string): Acc => ({ donorPersonId: s.donorPersonId, name, given: 0, toStudents: 0, charges: 0, students: new Set(), claims: new Set(),
    cats: new Map(), pGiven: 0, pToStudents: 0, pStudents: new Set(), pClaims: new Set() });
  const sourceOf = new Map(sources.map((s) => [s.key, s]));
  for (const s of sources) {
    const g = groupOf(s);
    if (!accs.has(g)) accs.set(g, blank(s, s.donorPersonId ? await donorName(db, s.donorPersonId, keys) : s.label));
    const a = accs.get(g)!;
    a.given += s.amountPaise;
    if (inPeriod(s.at)) a.pGiven += s.amountPaise;
  }
  for (const al of allocations) {
    const a = accs.get(groupOf(sourceOf.get(al.sourceKey)!))!;
    const u = useOf.get(al.useKey)!;
    if (!u.claim) { a.charges += al.amountPaise; continue; }
    a.toStudents += al.amountPaise;
    a.students.add(u.claim.studentPersonId); a.claims.add(u.key);
    a.cats.set(u.claim.categoryName, (a.cats.get(u.claim.categoryName) ?? 0) + al.amountPaise);
    if (inPeriod(u.at)) { a.pToStudents += al.amountPaise; a.pStudents.add(u.claim.studentPersonId); a.pClaims.add(u.key); }
  }
  const donors: DonorImpact[] = [...accs.values()].map((a) => ({
    donorPersonId: a.donorPersonId, name: a.name, givenPaise: a.given, toStudentsPaise: a.toStudents, bankChargesPaise: a.charges,
    unusedPaise: a.given - a.toStudents - a.charges, students: a.students.size, claims: a.claims.size,
    byCategory: [...a.cats].map(([name, amountPaise]) => ({ name, amountPaise })).sort((x, y) => y.amountPaise - x.amountPaise || x.name.localeCompare(y.name)),
    period: { givenPaise: a.pGiven, toStudentsPaise: a.pToStudents, students: a.pStudents.size, claims: a.pClaims.size },
  })).sort((x, y) => y.givenPaise - x.givenPaise || x.name.localeCompare(y.name));

  const paidUses = uses.filter((u) => u.claim && u.amountPaise > 0);
  const periodUses = paidUses.filter((u) => inPeriod(u.at));
  const unconfirmed = donations.filter((d) => !d.confirmed && !d.closed).reduce((s, d) => s + n(d.amount_paise), 0);
  return {
    period, donors, unconfirmedPaise: unconfirmed,
    totals: {
      givenPaise: given, toStudentsPaise: claimsOut, bankChargesPaise: used - claimsOut, unusedPaise: given - used,
      students: new Set(paidUses.map((u) => u.claim!.studentPersonId)).size, claims: paidUses.length,
      period: {
        givenPaise: sources.filter((s) => inPeriod(s.at)).reduce((t, s) => t + s.amountPaise, 0),
        toStudentsPaise: periodUses.reduce((t, u) => t + u.amountPaise, 0),
        students: new Set(periodUses.map((u) => u.claim!.studentPersonId)).size, claims: periodUses.length,
      },
    },
    ledger: { ties: problems.length === 0, problems, inBankPaise: inBank, pendingRefundsPaise: pendingRefunds, studentSidePaise: studentSide, bankChargesPaise: bankCharges },
  };
}

// ---------------------------------------------------------------- approvers

/** A decision that approves (in full, in part, or as the first of two approvals). */
export const APPROVING: readonly string[] = ["approved", "partly_approved", "awaiting_second_approval"];

export interface ApproverRow {
  personId: string;
  name: string;
  /** active, paused or deactivated; null for someone who decided as an approver but is no longer on the approver list. */
  status: string | null;
  approvals: number;
  rejections: number;
  infoRequests: number;
  /** Approvals out of approvals and rejections, in whole percent; null with no decisions. */
  approvalRatePercent: number | null;
  /** The average approved amount of their approvals, in paise; null with none. */
  averageApprovedPaise: number | null;
  /** Approvals of claims the fraud checks flagged. */
  overrides: number;
}

/** Each approver's decisions in the period. `onlyPersonId` limits it to one approver (an approver's own view). */
export async function approverReport(db: Db, period: Period, o: { onlyPersonId?: string } = {}, keys: Keys = getKeys()): Promise<ApproverRow[]> {
  const { rows } = await db.query<{ person_id: string; status: string | null; approvals: number; rejections: number; info: number; approved_sum: string | null; overrides: number }>(
    `WITH d AS (
       SELECT ev.actor_person_id AS person_id, ev.to_status, c.amount_approved_paise,
              EXISTS (SELECT 1 FROM claim_flags f WHERE f.claim_id = ev.claim_id) AS flagged
         FROM claim_events ev JOIN claims c ON c.id = ev.claim_id
        WHERE ev.kind = 'status' AND ev.actor_role = 'approver' AND ev.occurred_at >= $1 AND ev.occurred_at < $2)
     SELECT p.person_id, a.status,
            count(d.to_status) FILTER (WHERE d.to_status = ANY($3))::int AS approvals,
            count(d.to_status) FILTER (WHERE d.to_status = 'rejected')::int AS rejections,
            count(d.to_status) FILTER (WHERE d.to_status = 'info_requested')::int AS info,
            sum(d.amount_approved_paise) FILTER (WHERE d.to_status = ANY($3)) AS approved_sum,
            count(d.to_status) FILTER (WHERE d.to_status = ANY($3) AND d.flagged)::int AS overrides
       FROM (SELECT person_id FROM approvers UNION SELECT person_id FROM d) p
       LEFT JOIN approvers a ON a.person_id = p.person_id
       LEFT JOIN d ON d.person_id = p.person_id
      WHERE ($4::uuid IS NULL OR p.person_id = $4)
      GROUP BY p.person_id, a.status`, [period.from, period.to, APPROVING, o.onlyPersonId ?? null],
  );
  const out: ApproverRow[] = [];
  for (const r of rows) {
    const decided = r.approvals + r.rejections;
    out.push({
      personId: r.person_id, name: await displayName(db, r.person_id, keys), status: r.status,
      approvals: r.approvals, rejections: r.rejections, infoRequests: r.info,
      approvalRatePercent: decided ? Math.round((100 * r.approvals) / decided) : null,
      averageApprovedPaise: r.approvals ? Math.round(n(r.approved_sum) / r.approvals) : null,
      overrides: r.overrides,
    });
  }
  return out.sort((a, b) => b.approvals + b.rejections - (a.approvals + a.rejections) || a.name.localeCompare(b.name));
}

// ---------------------------------------------------------------- claims by category / year

export const CLAIM_GROUPINGS = ["category", "academic_year", "passing_year"] as const;
export type ClaimGrouping = (typeof CLAIM_GROUPINGS)[number];
export const GROUPING_LABELS: Record<ClaimGrouping, string> = { category: tr("Category"), academic_year: tr("Academic year"), passing_year: tr("Passing year") };

export interface ClaimGroupRow {
  key: string;
  label: string;
  submitted: number;
  students: number;
  requestedPaise: number;
  /** Claims with money paid out to the student (less what came back). */
  paid: number;
  paidPaise: number;
  rejected: number;
  /** Cancelled or expired. */
  closedUnpaid: number;
  /** Still in progress: being decided, waiting for funds or to be paid, or a payment came back. */
  open: number;
}

const GROUP_SQL: Record<ClaimGrouping, string> = {
  category: "cv.category_id::text",
  academic_year: "c.academic_year_end::text",
  passing_year: "s.passing_year::text",
};

/** Claims submitted in the period, grouped; money paid is as of now. */
export async function claimsReport(db: Db, period: Period, by: ClaimGrouping): Promise<ClaimGroupRow[]> {
  if (!CLAIM_GROUPINGS.includes(by)) throw new ReportError("invalid", `Group by one of ${CLAIM_GROUPINGS.join(", ")}`);
  const { rows } = await db.query<{ key: string; category: string | null; submitted: number; students: number; requested: string; paid: number; paid_sum: string | null; rejected: number; closed: number }>(
    `WITH out AS (
       SELECT t.source_id, sum(e.amount_paise) AS net
         FROM ledger_transactions t JOIN ledger_entries e ON e.transaction_id = t.id AND e.account = ANY($3)
        WHERE t.source_type = 'claim' GROUP BY t.source_id)
     SELECT ${GROUP_SQL[by]} AS key,
            ${by === "category" ? "(SELECT v.name FROM category_versions v WHERE v.category_id = cv.category_id ORDER BY v.version DESC LIMIT 1)" : "NULL"} AS category,
            count(*)::int AS submitted, count(DISTINCT c.student_person_id)::int AS students,
            COALESCE(sum(c.amount_requested_paise), 0) AS requested,
            count(*) FILTER (WHERE COALESCE(o.net, 0) > 0)::int AS paid,
            sum(o.net) FILTER (WHERE COALESCE(o.net, 0) > 0) AS paid_sum,
            count(*) FILTER (WHERE c.status = 'rejected')::int AS rejected,
            count(*) FILTER (WHERE c.status IN ('cancelled', 'expired') AND COALESCE(o.net, 0) <= 0)::int AS closed
       FROM claims c
       JOIN category_versions cv ON cv.id = c.category_version_id
       JOIN students s ON s.person_id = c.student_person_id
       LEFT JOIN out o ON o.source_id = c.id::text
      WHERE c.submitted_at >= $1 AND c.submitted_at < $2
      GROUP BY 1, 2`, [period.from, period.to, STUDENT_SIDE],
  );
  return rows.map((r) => ({
    key: r.key, label: by === "category" ? r.category ?? r.key : by === "academic_year" ? academicYearLabel(Number(r.key)) : r.key,
    submitted: r.submitted, students: r.students, requestedPaise: n(r.requested), paid: r.paid, paidPaise: n(r.paid_sum),
    rejected: r.rejected, closedUnpaid: r.closed, open: r.submitted - r.paid - r.rejected - r.closed,
  })).sort((a, b) => (by === "category" ? b.submitted - a.submitted || a.label.localeCompare(b.label) : b.key.localeCompare(a.key)));
}

// ---------------------------------------------------------------- CSV exports

const rs = (paise: number | null) => (paise === null ? "" : (paise / 100).toFixed(2));

export function impactCsv(r: ImpactReport): string {
  return toCsv(
    ["Donor", "Given (Rs)", "To students (Rs)", "Bank charges (Rs)", "Still in the fund (Rs)", "Students helped", "Claims paid", "Categories",
      `Given ${r.period.fromDate} to ${r.period.toDate} (Rs)`, `To students ${r.period.fromDate} to ${r.period.toDate} (Rs)`],
    r.donors.map((d) => [d.name, rs(d.givenPaise), rs(d.toStudentsPaise), rs(d.bankChargesPaise), rs(d.unusedPaise), d.students, d.claims,
      d.byCategory.map((c) => `${c.name}: ${rs(c.amountPaise)}`).join("; "), rs(d.period.givenPaise), rs(d.period.toStudentsPaise)]),
  );
}

export function approversCsv(rows: readonly ApproverRow[]): string {
  return toCsv(["Approver", "Status", "Approvals", "Rejections", "Information requests", "Approval rate (%)", "Average approved (Rs)", "Overrides (flagged claims approved)"],
    rows.map((r) => [r.name, r.status ?? "not an approver now", r.approvals, r.rejections, r.infoRequests, r.approvalRatePercent ?? "", rs(r.averageApprovedPaise), r.overrides]));
}

export function claimsCsv(rows: readonly ClaimGroupRow[], by: ClaimGrouping): string {
  return toCsv([GROUPING_LABELS[by], "Claims submitted", "Students", "Requested (Rs)", "Paid", "Paid (Rs)", "Rejected", "Cancelled or expired", "Still open"],
    rows.map((r) => [r.label, r.submitted, r.students, rs(r.requestedPaise), r.paid, rs(r.paidPaise), r.rejected, r.closedUnpaid, r.open]));
}

/** A CSV download is written in the audit log: who took which report, for which period. */
export async function auditExport(db: Db, p: { personId: string; role: Role; report: string; period: Period }, ctx: { ip?: string | null; device?: string | null; requestId?: string | null } = {}, keys: Keys = getKeys()): Promise<void> {
  await appendAudit(db, { actorPersonId: p.personId, actorRole: p.role, action: "report.exported", entityType: "report", entityId: p.report,
    reason: `${p.period.fromDate} to ${p.period.toDate}`, ip: ctx.ip ?? null, device: ctx.device ?? null, requestId: ctx.requestId ?? null }, keys);
}

// ---------------------------------------------------------------- sent to the sponsors

/** Weekly (plan section 10): the approver report for the last seven days, as a summary with a link to the full report. */
export async function sendWeeklyApproverReport(pool: Pool, now = new Date(), keys: Keys = getKeys()): Promise<{ sent: number }> {
  const period = lastDays(now, APPROVER_REPORT_DAYS);
  const rows = await approverReport(pool, period, {}, keys);
  const sum = (f: (r: ApproverRow) => number) => rows.reduce((s, r) => s + f(r), 0);
  const sent = await notifyRole(pool, "sponsor", {
    template: "report.weekly_approvers",
    vars: { from: period.fromDate, to: period.toDate, approvers: String(rows.filter((r) => r.approvals + r.rejections > 0).length),
      approvals: String(sum((r) => r.approvals)), rejections: String(sum((r) => r.rejections)), overrides: String(sum((r) => r.overrides)) },
    dedupeKey: `report.weekly_approvers:${period.fromDate}`,
  }, now);
  return { sent };
}

/** Monthly (plan section 10): last month's impact, as a summary with a link to each donor's report. */
export async function sendMonthlyImpactReport(pool: Pool, now = new Date(), keys: Keys = getKeys()): Promise<{ sent: number; ties: boolean }> {
  const month = previousIstMonth(now);
  const r = await impactReport(pool, monthPeriod(month), keys);
  const sent = await notifyRole(pool, "sponsor", {
    template: "report.monthly_impact",
    vars: { month, given: rupeesText(r.totals.period.givenPaise), paid: rupeesText(r.totals.period.toStudentsPaise), students: String(r.totals.period.students),
      claims: String(r.totals.period.claims), unused: rupeesText(r.totals.unusedPaise), ties: r.ledger.ties ? "It ties to the ledger." : "It does NOT tie to the ledger: open the report to see where." },
    dedupeKey: `report.monthly_impact:${month}`,
  }, now);
  return { sent, ties: r.ledger.ties };
}

// ---------------------------------------------------------------- one entry point for the page and the download

export const REPORTS = ["impact", "approvers", "claims"] as const;
export type ReportName = (typeof REPORTS)[number];
export interface ReportQuery { from?: string; to?: string; month?: string; by?: string }
export type Loaded =
  | { report: "impact"; period: Period; data: ImpactReport }
  | { report: "approvers"; period: Period; data: ApproverRow[]; own: boolean }
  | { report: "claims"; period: Period; by: ClaimGrouping; data: ClaimGroupRow[] };

/**
 * Loads a report for a viewer. The impact report covers a month (this month so far by default); the approver report the last
 * seven days and the claims report the academic year so far, unless dates are given. An approver gets only their own row.
 */
export async function loadReport(db: Db, viewer: { personId: string; roles: readonly Role[] }, report: string, q: ReportQuery, now = new Date(), keys: Keys = getKeys()): Promise<Loaded> {
  const access = reportAccess(viewer.roles);
  if (!REPORTS.includes(report as ReportName)) throw new ReportError("invalid", `Unknown report; one of ${REPORTS.join(", ")}`);
  if (access === null || (access === "own" && report !== "approvers")) throw new ReportError("forbidden", "This report is for sponsors and owners");
  const dates = async (fallback: () => Period | Promise<Period>) => (q.from || q.to ? periodOf(q.from ?? q.to!, q.to ?? q.from!) : fallback());
  if (report === "impact") {
    const period = q.month ? monthPeriod(q.month) : await dates(() => periodOf(`${istMonth(now)}-01`, istDate(now)));
    return { report, period, data: await impactReport(db, period, keys) };
  }
  if (report === "approvers") {
    const period = await dates(() => lastDays(now, APPROVER_REPORT_DAYS));
    const own = access === "own";
    return { report, period, own, data: await approverReport(db, period, own ? { onlyPersonId: viewer.personId } : {}, keys) };
  }
  const by = (q.by ?? "category") as ClaimGrouping;
  if (!CLAIM_GROUPINGS.includes(by)) throw new ReportError("invalid", `Group by one of ${CLAIM_GROUPINGS.join(", ")}`);
  const period = await dates(() => academicYearToDate(db, now));
  return { report: "claims", period, by, data: await claimsReport(db, period, by) };
}

/** The CSV file of a loaded report. */
export function reportFile(l: Loaded): { filename: string; body: string } {
  const span = `${l.period.fromDate}_to_${l.period.toDate}`;
  switch (l.report) {
    case "impact": return { filename: `ssdf-impact-${span}.csv`, body: impactCsv(l.data) };
    case "approvers": return { filename: `ssdf-approvers-${span}.csv`, body: approversCsv(l.data) };
    case "claims": return { filename: `ssdf-claims-by-${l.by.replace("_", "-")}-${span}.csv`, body: claimsCsv(l.data, l.by) };
  }
}
