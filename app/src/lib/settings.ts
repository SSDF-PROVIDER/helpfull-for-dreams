import { ADVISORY_LOCKS } from "./locks";
import { rupees } from "./money";
import type { Pool } from "pg";
import type { Db } from "./db-types";
import { appendAudit } from "./audit";
import { getKeys } from "./crypto";
import type { Keys } from "./crypto";
import { approveAndExecute, assertMayInitiate, rejectAction, requestAction } from "./two-person";
import { withTransaction } from "./tx";

/**
 * Versioned settings (issue #26): every threshold, cap, grace period and other [default] value in the
 * plan. A change needs a second person (two-person rule) and creates a NEW immutable version.
 * A claim stores the version that decided it and is always judged by that version, so lowering a cap
 * never touches claims already in flight. Money is in whole paise.
 */
interface IntDef { kind: "int"; default: number; min: number; max: number; unit: string; description: string; scope?: "global" }
interface EnumDef { kind: "enum"; default: string; options: readonly string[]; description: string }

export const SETTINGS = {
  // approval and money limits
  two_approver_threshold_paise: { kind: "int", default: rupees(10_000), min: rupees(1_000), max: rupees(1_000_000), unit: "paise", description: "Approved amounts above this need a second approver" },
  auto_approve_max_paise: { kind: "int", default: rupees(10_000), min: 0, max: rupees(1_000_000), unit: "paise", description: "Largest reimbursement that can be approved automatically" },
  approver_daily_cap_paise: { kind: "int", default: rupees(50_000), min: rupees(1_000), max: rupees(10_000_000), unit: "paise", description: "Most one approver can approve in a day" },
  refund_two_person_threshold_paise: { kind: "int", default: rupees(5_000), min: 0, max: rupees(1_000_000), unit: "paise", description: "Refunds above this need a second person" },
  low_pool_alert_paise: { kind: "int", default: rupees(25_000), min: 0, max: rupees(100_000_000), unit: "paise", description: "Alert sponsors when the pool falls below this" },
  daily_payment_limit_paise: { kind: "int", default: rupees(100_000), min: rupees(1_000), max: rupees(100_000_000), unit: "paise", description: "Most the fund pays out in a day" },
  manual_payments_per_day: { kind: "int", default: 15, min: 1, max: 500, unit: "payments", description: "Manual payments a day before moving to automatic payouts" },
  same_account_hold_count: { kind: "int", default: 3, min: 1, max: 20, unit: "payments", description: "Payments to the same bank account that trigger a hold" },
  same_account_hold_days: { kind: "int", default: 7, min: 1, max: 60, unit: "days", description: "Window for the same-account hold" },
  // claim rules
  advance_auto_approve_basis: { kind: "enum", default: "category_min", options: ["category_min", "off"], description: "Advances up to the category minimum are approved automatically" },
  auto_approvals_per_month: { kind: "int", default: 2, min: 0, max: 20, unit: "claims", description: "Automatic approvals per student per month" },
  post_check_sample_pct: { kind: "int", default: 5, min: 0, max: 100, unit: "percent", description: "Share of automatic approvals checked by a person afterwards" },
  unbilled_advances_per_student: { kind: "int", default: 1, min: 1, max: 5, unit: "advances", description: "Open advances without a bill per student" },
  bill_grace_days: { kind: "int", default: 14, min: 1, max: 60, unit: "days", description: "Days to upload a bill after an advance is paid" },
  bill_extension_days: { kind: "int", default: 7, min: 1, max: 30, unit: "days", description: "Length of the single bill extension" },
  course_first_part_pct: { kind: "int", default: 60, min: 40, max: 60, unit: "percent", description: "Share of a course paid before completion (60, or 40)" },
  course_proof_due_days: { kind: "int", default: 30, min: 1, max: 120, unit: "days", description: "Days after the course ends to submit proof" },
  course_unfinished_per_student: { kind: "int", default: 1, min: 1, max: 5, unit: "courses", description: "Unfinished staged courses per student" },
  instalment_lead_days: { kind: "int", default: 7, min: 0, max: 30, unit: "days", description: "A course on the institute's dates: each part can be paid from this many days before its date" },
  academic_year_start_month: { kind: "int", default: 6, min: 1, max: 12, unit: "month", scope: "global", description: "Month the academic year starts (6 = June); allowances reset and graduation happens then" },
  graduation_review_days_before: { kind: "int", default: 30, min: 1, max: 120, unit: "days", description: "Admin gets the graduation review list, and final-year students a notice, this many days before the rollover" },
  graduate_claim_window_years: { kind: "int", default: 3, min: 0, max: 10, unit: "years", description: "Years after the passing year a graduate can still claim" },
  // time limits
  approver_sla_days: { kind: "int", default: 3, min: 1, max: 30, unit: "days", description: "Time an approver has to decide" },
  emergency_sla_working_hours: { kind: "int", default: 8, min: 1, max: 72, unit: "hours", description: "Working hours to decide an Emergency claim" },
  ticket_response_days: { kind: "int", default: 30, min: 1, max: 90, unit: "days", description: "Days to answer a student's help request (the grievance response target)" },
  emergency_proof_days: { kind: "int", default: 7, min: 1, max: 30, unit: "days", description: "Days after an Emergency claim to send its proof" },
  draft_expiry_days: { kind: "int", default: 30, min: 1, max: 365, unit: "days", description: "A draft claim expires after" },
  info_requested_expiry_days: { kind: "int", default: 14, min: 1, max: 90, unit: "days", description: "Time a student has to answer a request for information" },
  partly_approved_reply_days: { kind: "int", default: 7, min: 1, max: 60, unit: "days", description: "Time to accept or cancel a part-approved claim" },
  appeal_window_days: { kind: "int", default: 7, min: 1, max: 60, unit: "days", description: "Time to appeal a rejection" },
  queue_protect_days: { kind: "int", default: 14, min: 0, max: 60, unit: "days", description: "A claim waiting for funds this long is paid before anyone behind it (0 = strict order: nobody is ever passed over)" },
  waiting_for_funds_expiry_days: { kind: "int", default: 60, min: 1, max: 365, unit: "days", description: "A claim waiting for funds expires after" },
  unconfirmed_alert_days: { kind: "int", default: 3, min: 1, max: 30, unit: "days", description: "Alert when a payment is unconfirmed this long" },
  unmatched_line_alert_days: { kind: "int", default: 3, min: 1, max: 30, unit: "days", description: "Remind sponsors of bank statement lines still unmatched after" },
  not_received_after_days: { kind: "int", default: 3, min: 1, max: 30, unit: "days", description: "The student 'Not received' button appears after" },
  not_received_window_days: { kind: "int", default: 30, min: 7, max: 365, unit: "days", description: "Once a paid claim has moved on (settled, waiting for a course certificate, bill overdue), the 'Not received' button stays this long after the payment" },
  inactive_approver_pause_days: { kind: "int", default: 14, min: 1, max: 180, unit: "days", description: "An approver with no activity and an empty queue is paused after" },
  approver_term_months: { kind: "int", default: 12, min: 1, max: 60, unit: "months", description: "Approver term" },
  statement_upload_frequency: { kind: "enum", default: "weekly", options: ["weekly", "daily"], description: "How often the bank statement is uploaded" },
  // retention
  bank_details_extra_years_after_graduation: { kind: "int", default: 1, min: 0, max: 10, unit: "years", description: "Bank details kept this long after graduation" },
  claim_documents_years: { kind: "int", default: 8, min: 1, max: 30, unit: "years", description: "Claim documents and bills" },
  payment_records_years: { kind: "int", default: 8, min: 1, max: 30, unit: "years", description: "Payment proofs and bank statements" },
  ledger_audit_years: { kind: "int", default: 8, min: 1, max: 30, unit: "years", description: "Ledger and audit log" },
  fallback_proof_days: { kind: "int", default: 90, min: 1, max: 365, unit: "days", description: "Sign-up proof images are kept this long after the decision" },
  // private requests (owners only)
  wellbeing_open_per_student: { kind: "int", default: 3, min: 1, max: 10, unit: "requests", scope: "global", description: "Well-being requests one student can have open at a time" },
  incident_open_per_reporter: { kind: "int", default: 3, min: 1, max: 20, unit: "reports", scope: "global", description: "Incident reports one person can have open at a time" },
} as const satisfies Record<string, IntDef | EnumDef>;

export type SettingKey = keyof typeof SETTINGS;
export type RuleValues = { [K in SettingKey]: (typeof SETTINGS)[K] extends { kind: "int" } ? number : string };
export const SETTING_KEYS = Object.keys(SETTINGS) as SettingKey[];
export const DEFAULTS = Object.fromEntries(SETTING_KEYS.map((k) => [k, SETTINGS[k].default])) as RuleValues;

/** "global" settings are changed by two owners; all the others ("rules") by two sponsors. */
export type SettingScope = "rules" | "global" | "any";
export const scopeOf = (key: SettingKey): "rules" | "global" => ((SETTINGS[key] as { scope?: "global" }).scope === "global" ? "global" : "rules");

export function validateChanges(changes: Record<string, unknown>, scope: SettingScope = "any"): { ok: true; changes: Partial<RuleValues> } | { ok: false; problems: string[] } {
  const problems: string[] = [];
  const out: Record<string, unknown> = {};
  if (Object.keys(changes).length === 0) problems.push("no changes given");
  for (const [key, value] of Object.entries(changes)) {
    const def = (SETTINGS as Record<string, IntDef | EnumDef>)[key];
    if (!def) { problems.push(`${key}: unknown setting`); continue; }
    if (scope !== "any" && scopeOf(key as SettingKey) !== scope) { problems.push(`${key}: ${scope === "rules" ? "this is a global setting, changed by two owners" : "this is a rule, changed by two sponsors"}`); continue; }
    if (def.kind === "int") {
      if (typeof value !== "number" || !Number.isInteger(value)) problems.push(`${key}: must be a whole number${def.unit === "paise" ? " of paise" : ""}`);
      else if (value < def.min || value > def.max) problems.push(`${key}: must be between ${def.min} and ${def.max}`);
      else out[key] = value;
    } else if (typeof value !== "string" || !def.options.includes(value)) problems.push(`${key}: must be one of ${def.options.join(", ")}`);
    else out[key] = value;
  }
  return problems.length > 0 ? { ok: false, problems } : { ok: true, changes: out as Partial<RuleValues> };
}

export class SettingsError extends Error {
  constructor(public code: "invalid" | "reason_required" | "no_effect", message: string, public problems: string[] = []) {
    super(message);
    this.name = "SettingsError";
  }
}

export interface RuleSet { version: number; values: RuleValues; createdAt: Date }

/** Saved values plus defaults for any setting added after that version was created. */
const merge = (saved: Record<string, unknown>): RuleValues => {
  const out: Record<string, unknown> = { ...DEFAULTS };
  for (const k of SETTING_KEYS) if (k in saved) out[k] = saved[k];
  return out as RuleValues;
};

/** The first version holds the plan's defaults. Created once, on first use. */
async function ensureBaseline(db: Db): Promise<void> {
  if ((await db.query("SELECT 1 FROM rule_sets LIMIT 1")).rows.length > 0) return;
  await db.query("SELECT pg_advisory_xact_lock($1)", [ADVISORY_LOCKS.ruleSets]);
  await db.query("INSERT INTO rule_sets (version, values, reason) VALUES (1, $1, 'plan defaults') ON CONFLICT DO NOTHING", [JSON.stringify(DEFAULTS)]);
}

export async function currentRuleSet(db: Db): Promise<RuleSet> {
  await ensureBaseline(db);
  const r = (await db.query<{ version: number; values: Record<string, unknown>; created_at: Date }>("SELECT version, values, created_at FROM rule_sets ORDER BY version DESC LIMIT 1")).rows[0]!;
  return { version: r.version, values: merge(r.values), createdAt: r.created_at };
}

/** The rules a claim was decided under. Never changes after the fact. */
export async function ruleSetVersion(db: Db, version: number): Promise<RuleSet | null> {
  await ensureBaseline(db);
  const r = (await db.query<{ version: number; values: Record<string, unknown>; created_at: Date }>("SELECT version, values, created_at FROM rule_sets WHERE version = $1", [version])).rows[0];
  return r ? { version: r.version, values: merge(r.values), createdAt: r.created_at } : null;
}

/** The number a new claim stores when it is submitted. */
export const stampRuleVersion = async (db: Db): Promise<number> => (await currentRuleSet(db)).version;

/** A sponsor proposes new values. Nothing changes until a different sponsor approves. */
export async function proposeRuleChange(
  pool: Pool, p: { proposedBy: string; changes: Record<string, unknown>; reason: string }, now = new Date(), keys: Keys = getKeys(),
): Promise<string> {
  return propose(pool, "rules.change", p, now, keys);
}

/** The same for global settings (the academic year start): two owners instead of two sponsors. */
export const proposeGlobalChange = (pool: Pool, p: { proposedBy: string; changes: Record<string, unknown>; reason: string }, now = new Date(), keys: Keys = getKeys()) =>
  propose(pool, "settings.global", p, now, keys);

async function propose(
  pool: Pool, kind: "rules.change" | "settings.global", p: { proposedBy: string; changes: Record<string, unknown>; reason: string }, now: Date, keys: Keys,
): Promise<string> {
  await assertMayInitiate(pool, kind, p.proposedBy); // first, so nobody without the role learns what the rules are
  if (!p.reason.trim()) throw new SettingsError("reason_required", "Say why the rule is changing");
  const v = validateChanges(p.changes, kind === "rules.change" ? "rules" : "global");
  if (!v.ok) throw new SettingsError("invalid", "Some values are not allowed", v.problems);
  return withTransaction(pool, async (db) => {
    const cur = await currentRuleSet(db);
    const same = Object.entries(v.changes).filter(([k, val]) => cur.values[k as SettingKey] === val).map(([k]) => k);
    if (same.length === Object.keys(v.changes).length) throw new SettingsError("no_effect", "These values are already in force", same);
    return requestAction(db, { kind, initiatedBy: p.proposedBy, payload: { changes: v.changes }, reason: p.reason.trim() }, now, keys);
  });
}

/**
 * The second sponsor approves: a new version is created from the CURRENT values plus the proposed
 * changes (so two approvals in a row both take effect), in the same transaction as the approval.
 */
export const approveGlobalChange = (pool: Pool, p: { id: string; approvedBy: string }, now = new Date(), keys: Keys = getKeys()) => approveRuleChange(pool, p, now, keys);

export async function approveRuleChange(pool: Pool, p: { id: string; approvedBy: string }, now = new Date(), keys: Keys = getKeys()): Promise<{ version: number }> {
  return approveAndExecute(pool, p, async (db, action) => {
    const v = validateChanges((action.payload as { changes?: Record<string, unknown> }).changes ?? {}, action.kind === "settings.global" ? "global" : "rules");
    if (!v.ok) throw new SettingsError("invalid", "The proposed values are no longer valid", v.problems);
    await db.query("SELECT pg_advisory_xact_lock($1)", [ADVISORY_LOCKS.ruleSets]);
    const cur = await currentRuleSet(db);
    const next = { ...cur.values, ...v.changes };
    const version = cur.version + 1;
    await db.query(
      "INSERT INTO rule_sets (version, values, created_by, approved_by, action_id, reason, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7)",
      [version, JSON.stringify(next), action.initiatedBy, p.approvedBy, action.id, action.reason, now],
    );
    const diff = Object.fromEntries(Object.entries(v.changes).map(([k, to]) => [k, { from: cur.values[k as SettingKey], to }]));
    await appendAudit(db, { actorPersonId: p.approvedBy, actorRole: action.kind === "settings.global" ? "owner" : "sponsor", action: "settings.changed", entityType: "rule_set", entityId: String(version), reason: JSON.stringify({ proposedBy: action.initiatedBy, changes: diff }) }, keys);
    return { version };
  }, now, keys);
}

export const rejectRuleChange = (pool: Pool, p: { id: string; rejectedBy: string; reason?: string }, now = new Date(), keys: Keys = getKeys()) => rejectAction(pool, p, now, keys);
