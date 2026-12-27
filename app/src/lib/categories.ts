import type { Pool } from "pg";
import type { Db } from "./db-types";
import { appendAudit } from "./audit";
import { getKeys } from "./crypto";
import type { Keys } from "./crypto";
import { CLAIM_TYPES, SUPPORT_PERIODS } from "./domain";
import type { ClaimType, SupportPeriod } from "./domain";
import { DomainError } from "./domain-error";
import { istDate, istDayRange } from "./time";
import { reviewCycleProblems, reviewCycleWords } from "./review-cycles";
import type { ReviewCycle } from "./review-cycles";
import { ADVISORY_LOCKS } from "./locks";
import { formatRupees } from "./money";
import { approveAndExecute, assertMayInitiate, rejectAction, requestAction } from "./two-person";
import { withTransaction } from "./tx";

/**
 * Categories (issue #34, plan section 3). A category is what a student claims for (books, hostel, health...).
 * Every add, edit, retire or restore needs a second sponsor and saves a NEW immutable version. A claim stores
 * the version id it was made under, so later changes never reach claims already made.
 */
export interface CategoryData {
  name: string;
  group: string;
  description: string;
  supportPeriod: SupportPeriod;
  minPaise: number;
  typicalPaise: number;
  maxPaise: number;
  /** Always includes "reimbursement". */
  claimTypes: ClaimType[];
  health: boolean;
  emergency: boolean;
  /** Takes claims only from / until these India dates (YYYY-MM-DD, inclusive); null is no limit. Never set on an Emergency category. */
  openFrom?: string | null;
  openUntil?: string | null;
  /** FR-04: an advance or a course (paid before the bill exists) needs a quotation before it is sent. */
  quotationRequired?: boolean;
  /** Section 7: routine claims wait for the category's review day (see review-cycles.ts). Never on an Emergency category. */
  reviewCycle?: ReviewCycle | null;
  reviewDay?: number | null;
}

export interface CategoryVersion extends CategoryData {
  /** The version's own id: this is what a claim stores. */
  id: string;
  categoryId: string;
  version: number;
  retired: boolean;
  reason: string | null;
  createdAt: Date;
}

/** The limits the database also enforces (CHECK constraints), so a mistake is caught with a clear message first. */
export const CATEGORY_LIMITS = { nameMin: 2, nameMax: 80, groupMin: 2, groupMax: 60, descriptionMax: 300, minPaiseFloor: 100, maxPaiseCeiling: 100_000_000 } as const;

/** The message for amounts out of order. One definition, used by the check and by the tests. */
export const ORDER_PROBLEM = "Min, Typical and Max must go up in that order";

export type CategoryOp = "create" | "edit" | "retire" | "restore";
const OPS: readonly CategoryOp[] = ["create", "edit", "retire", "restore"];

export class CategoryError extends DomainError {
  declare code: "invalid" | "reason_required" | "unknown_category" | "retired" | "not_open" | "type_not_allowed" | "name_taken" | "no_effect" | "already_retired" | "not_retired" | "reopen_first";
  constructor(code: CategoryError["code"], message: string, public problems: string[] = []) {
    super(code, message, code === "unknown_category" ? 404 : code === "name_taken" ? 409 : 400, { problems });
  }
}

const FIELD_LABELS: Record<keyof CategoryData, string> = {
  name: "name", group: "group", description: "what it covers", supportPeriod: "support period", minPaise: "Min", typicalPaise: "Typical", maxPaise: "Max", claimTypes: "claim types", health: "health flag", emergency: "emergency flag",
  openFrom: "open for claims from", openUntil: "open for claims until",
  quotationRequired: "quotation needed", reviewCycle: "review cycle", reviewDay: "review day",
};
const DATA_KEYS = Object.keys(FIELD_LABELS) as (keyof CategoryData)[];

const isMoney = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v);
const sameClaimTypes = (a: readonly string[], b: readonly string[]) => a.length === b.length && [...a].sort().every((x, i) => x === [...b].sort()[i]);

/** Checks a complete category and returns what is wrong, in plain words. Empty means it is fine. */
export function categoryProblems(d: Partial<CategoryData>): string[] {
  const L = CATEGORY_LIMITS, out: string[] = [];
  const text = (v: unknown, label: string, min: number, max: number) => {
    if (typeof v !== "string" || v.trim().length < min || v.trim().length > max) out.push(`${label}: ${min === 0 ? `at most ${max}` : `${min} to ${max}`} characters`);
  };
  text(d.name, "name", L.nameMin, L.nameMax);
  text(d.group, "group", L.groupMin, L.groupMax);
  text(d.description ?? "", "what it covers", 0, L.descriptionMax);
  if (!SUPPORT_PERIODS.includes(d.supportPeriod as SupportPeriod)) out.push(`support period: choose one of ${SUPPORT_PERIODS.join(", ")}`);
  const money = [["Min", d.minPaise], ["Typical", d.typicalPaise], ["Max", d.maxPaise]] as const;
  for (const [label, v] of money) if (!isMoney(v)) out.push(`${label}: must be a whole number of paise`);
  if (money.every(([, v]) => isMoney(v))) {
    const [min, typical, max] = [d.minPaise!, d.typicalPaise!, d.maxPaise!];
    if (min < L.minPaiseFloor) out.push(`Min: at least ${formatRupees(L.minPaiseFloor)}`);
    if (max > L.maxPaiseCeiling) out.push(`Max: at most ${formatRupees(L.maxPaiseCeiling)}`);
    if (!(min <= typical && typical <= max)) out.push(ORDER_PROBLEM);
  }
  const types = d.claimTypes;
  if (!Array.isArray(types) || types.some((x) => !CLAIM_TYPES.includes(x))) out.push(`claim types: only ${CLAIM_TYPES.join(", ")}`);
  else {
    if (new Set(types).size !== types.length) out.push("claim types: each one only once");
    if (!types.includes("reimbursement")) out.push("claim types: reimbursement must be allowed in every category");
    if (d.emergency && types.includes("staged")) out.push("an emergency category cannot be paid in stages");
  }
  const isDay = (v: unknown) => v === null || v === undefined || (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && istDayRange(v) !== null);
  if (!isDay(d.openFrom)) out.push("open for claims from: a date, or empty");
  if (!isDay(d.openUntil)) out.push("open for claims until: a date, or empty");
  if (d.openFrom && d.openUntil && isDay(d.openFrom) && isDay(d.openUntil) && d.openFrom > d.openUntil) out.push("the opening date must be on or before the closing date");
  if (d.emergency && (d.openFrom || d.openUntil)) out.push("an emergency category is always open: leave its dates empty");
  if (typeof d.health !== "boolean") out.push("health flag: yes or no");
  if (typeof d.emergency !== "boolean") out.push("emergency flag: yes or no");
  if (d.quotationRequired !== undefined && typeof d.quotationRequired !== "boolean") out.push("quotation needed: yes or no");
  out.push(...reviewCycleProblems(d.reviewCycle ?? null, d.reviewDay ?? null));
  if (d.emergency && d.reviewCycle) out.push("an emergency category is never held for a review day: leave its review cycle empty");
  return out;
}

const clean = (d: CategoryData): CategoryData => ({
  ...d, name: d.name.trim(), group: d.group.trim(), description: (d.description ?? "").trim(), claimTypes: CLAIM_TYPES.filter((t) => d.claimTypes.includes(t)),
  openFrom: d.openFrom || null, openUntil: d.openUntil || null,
  quotationRequired: d.quotationRequired === true, reviewCycle: d.reviewCycle || null, reviewDay: d.reviewCycle ? d.reviewDay ?? null : null,
});

// ---------- reading ----------
interface Row {
  id: string; category_id: string; version: number; name: string; group_name: string; description: string; support_period: SupportPeriod;
  min_paise: string; typical_paise: string; max_paise: string; claim_types: ClaimType[]; health: boolean; emergency: boolean; retired: boolean; reason: string | null; created_at: Date;
  open_from: string | null; open_until: string | null;
  quotation_required: boolean; review_cycle: ReviewCycle | null; review_day: number | null;
}
const COLUMNS = "id, category_id, version, name, group_name, description, support_period, min_paise, typical_paise, max_paise, claim_types, health, emergency, retired, reason, created_at, to_char(open_from, 'YYYY-MM-DD') AS open_from, to_char(open_until, 'YYYY-MM-DD') AS open_until, quotation_required, review_cycle, review_day";
const toVersion = (r: Row): CategoryVersion => ({
  id: r.id, categoryId: r.category_id, version: r.version, name: r.name, group: r.group_name, description: r.description, supportPeriod: r.support_period,
  minPaise: Number(r.min_paise), typicalPaise: Number(r.typical_paise), maxPaise: Number(r.max_paise), claimTypes: r.claim_types, health: r.health, emergency: r.emergency,
  retired: r.retired, reason: r.reason, createdAt: r.created_at, openFrom: r.open_from, openUntil: r.open_until,
  quotationRequired: r.quotation_required, reviewCycle: r.review_cycle, reviewDay: r.review_day,
});

/** Whether a category takes new claims on this day (India date), and if not, why in words. Emergency is always open. */
export function openState(v: Pick<CategoryData, "openFrom" | "openUntil" | "emergency">, now = new Date()): { open: true } | { open: false; why: string } {
  if (v.emergency) return { open: true };
  const today = istDate(now);
  if (v.openFrom && today < v.openFrom) return { open: false, why: `It takes claims from ${v.openFrom}` };
  if (v.openUntil && today > v.openUntil) return { open: false, why: `It stopped taking claims after ${v.openUntil}` };
  return { open: true };
}

/** The latest version of every category. Retired ones only when asked. */
export async function listCategories(db: Db, opts: { includeRetired?: boolean } = {}): Promise<CategoryVersion[]> {
  const { rows } = await db.query<Row>(`SELECT DISTINCT ON (category_id) ${COLUMNS} FROM category_versions ORDER BY category_id, version DESC`);
  return rows.map(toVersion).filter((c) => opts.includeRetired || !c.retired).sort((a, b) => a.group.localeCompare(b.group) || a.name.localeCompare(b.name));
}

export async function currentVersion(db: Db, categoryId: string, lock = false): Promise<CategoryVersion | null> {
  const r = (await db.query<Row>(`SELECT ${COLUMNS} FROM category_versions WHERE category_id = $1 ORDER BY version DESC LIMIT 1${lock ? " FOR UPDATE" : ""}`, [categoryId])).rows[0];
  return r ? toVersion(r) : null;
}

/** Exactly what a claim was made under. Never changes after the fact. */
export async function getCategoryVersion(db: Db, versionId: string): Promise<CategoryVersion | null> {
  const r = (await db.query<Row>(`SELECT ${COLUMNS} FROM category_versions WHERE id = $1`, [versionId])).rows[0];
  return r ? toVersion(r) : null;
}

/** Every version of one category, newest first, for the history on the sponsor screen. */
export async function categoryHistory(db: Db, categoryId: string): Promise<CategoryVersion[]> {
  return (await db.query<Row>(`SELECT ${COLUMNS} FROM category_versions WHERE category_id = $1 ORDER BY version DESC`, [categoryId])).rows.map(toVersion);
}

/**
 * Call this when a student starts or submits a claim. Returns the version the claim must store, or throws when the
 * category is unknown or retired, or does not allow the chosen claim type.
 */
export async function versionForNewClaim(db: Db, categoryId: string, claimType?: ClaimType, now = new Date()): Promise<CategoryVersion> {
  const v = await currentVersion(db, categoryId);
  if (!v) throw new CategoryError("unknown_category", "We could not find that category");
  if (v.retired) throw new CategoryError("retired", "This category is closed to new claims");
  const window = openState(v, now);
  if (!window.open) throw new CategoryError("not_open", `This category is not taking claims now. ${window.why}.`);
  if (claimType && !v.claimTypes.includes(claimType)) throw new CategoryError("type_not_allowed", `This category does not allow a ${claimType} claim`);
  return v;
}

// ---------- changing (two-person) ----------
export interface CategoryProposal { proposedBy: string; op: CategoryOp; categoryId?: string; data?: Partial<CategoryData>; reason: string }
export interface CategoryPayload { op: CategoryOp; categoryId?: string; data?: Partial<CategoryData> }

/** The fields in `data` that really differ from what is in force. */
function changedFields(current: CategoryData, data: Partial<CategoryData>): Partial<CategoryData> {
  const out: Record<string, unknown> = {};
  for (const k of DATA_KEYS) {
    if (!(k in data) || data[k] === undefined) continue;
    // Compared the way it will be saved: spaces at the ends of text are dropped, so adding one is not a change.
    const given = typeof data[k] === "string" ? (data[k] as string).trim() : data[k];
    const same = k === "claimTypes" ? sameClaimTypes(current.claimTypes, data.claimTypes ?? [])
      : k === "openFrom" || k === "openUntil" || k === "reviewCycle" || k === "reviewDay" ? (current[k] || null) === (given || null) // empty and none are the same
      : k === "quotationRequired" ? (current[k] === true) === (given === true)
      : current[k] === given;
    if (!same) out[k] = data[k];
  }
  return out as Partial<CategoryData>;
}

/** A name may be used once, among all categories including retired ones, ignoring capitals. */
async function assertNameFree(db: Db, name: string, exceptCategoryId?: string): Promise<void> {
  const mine = (await listCategories(db, { includeRetired: true })).find((c) => c.name.toLowerCase() === name.trim().toLowerCase() && c.categoryId !== exceptCategoryId);
  if (mine) throw new CategoryError("name_taken", `There is already a category called "${mine.name}"`);
}

/** The new category data an operation would produce from what is in force now, checked. Throws when it is not allowed. */
async function resolve(db: Db, payload: CategoryPayload): Promise<{ next: CategoryData; current: CategoryVersion | null; retired: boolean; changed: Partial<CategoryData> }> {
  if (!OPS.includes(payload.op)) throw new CategoryError("invalid", "Unknown operation");
  if (payload.op === "create") {
    const problems = categoryProblems(payload.data ?? {});
    if (problems.length > 0) throw new CategoryError("invalid", "Some values are not allowed", problems);
    const next = clean(payload.data as CategoryData);
    await assertNameFree(db, next.name);
    return { next, current: null, retired: false, changed: next };
  }
  const current = payload.categoryId ? await currentVersion(db, payload.categoryId) : null;
  if (!current) throw new CategoryError("unknown_category", "We could not find that category");
  const { id: _i, categoryId: _c, version: _v, retired, reason: _r, createdAt: _t, ...base } = current;
  if (payload.op === "retire") {
    if (retired) throw new CategoryError("already_retired", "This category is already retired");
    return { next: base, current, retired: true, changed: {} };
  }
  if (payload.op === "restore") {
    if (!retired) throw new CategoryError("not_retired", "This category is not retired");
    await assertNameFree(db, base.name, current.categoryId);
    return { next: base, current, retired: false, changed: {} };
  }
  if (retired) throw new CategoryError("reopen_first", "This category is retired. Reopen it first, then change it.");
  const changed = changedFields(base, payload.data ?? {});
  if (Object.keys(changed).length === 0) throw new CategoryError("no_effect", "Nothing is different from what is in force");
  const merged = clean({ ...base, ...changed });
  const problems = categoryProblems(merged);
  if (problems.length > 0) throw new CategoryError("invalid", "Some values are not allowed", problems);
  if (changed.name !== undefined) await assertNameFree(db, merged.name, current.categoryId);
  return { next: merged, current, retired, changed };
}

/** A sponsor proposes a change. Nothing changes until a different sponsor approves. Returns the request id. */
export async function proposeCategoryChange(pool: Pool, p: CategoryProposal, now = new Date(), keys: Keys = getKeys()): Promise<string> {
  await assertMayInitiate(pool, "category.change", p.proposedBy); // first, so nobody without the role learns anything
  if (!p.reason.trim()) throw new CategoryError("reason_required", "Say why the category is changing");
  return withTransaction(pool, async (db) => {
    const { changed } = await resolve(db, p);
    const payload: CategoryPayload = { op: p.op, categoryId: p.categoryId, data: p.op === "create" ? p.data : p.op === "edit" ? changed : undefined };
    return requestAction(db, { kind: "category.change", initiatedBy: p.proposedBy, subject: p.categoryId, payload: payload as unknown as Record<string, unknown>, reason: p.reason.trim() }, now, keys);
  });
}

const VERB: Record<CategoryOp, string> = { create: "created", edit: "edited", retire: "retired", restore: "restored" };

/** The second sponsor approves: the new version is written in the same transaction as the approval. */
export async function approveCategoryChange(pool: Pool, p: { id: string; approvedBy: string }, now = new Date(), keys: Keys = getKeys()): Promise<{ categoryId: string; versionId: string; version: number }> {
  return approveAndExecute(pool, p, async (db, action) => {
    const payload = action.payload as unknown as CategoryPayload;
    await db.query("SELECT pg_advisory_xact_lock($1)", [ADVISORY_LOCKS.categories]); // one change at a time, so names stay unique and versions stay in order
    const r = await resolve(db, payload); // re-checked against what is in force NOW, not when it was asked
    let categoryId = payload.categoryId;
    if (payload.op === "create") categoryId = (await db.query<{ id: string }>("INSERT INTO categories DEFAULT VALUES RETURNING id")).rows[0]!.id;
    const version = (r.current?.version ?? 0) + 1;
    const n = r.next;
    const ins = await db.query<{ id: string }>(
      `INSERT INTO category_versions (category_id, version, name, group_name, description, support_period, min_paise, typical_paise, max_paise, claim_types, health, emergency, retired, created_by, approved_by, action_id, reason, created_at, open_from, open_until, quotation_required, review_cycle, review_day)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23) RETURNING id`,
      [categoryId, version, n.name, n.group, n.description, n.supportPeriod, n.minPaise, n.typicalPaise, n.maxPaise, n.claimTypes, n.health, n.emergency, r.retired, action.initiatedBy, p.approvedBy, action.id, action.reason, now, n.openFrom ?? null, n.openUntil ?? null, n.quotationRequired === true, n.reviewCycle ?? null, n.reviewDay ?? null],
    );
    const diff = payload.op === "edit" ? Object.fromEntries(Object.keys(r.changed).map((k) => [k, { from: r.current![k as keyof CategoryData], to: r.changed[k as keyof CategoryData] }])) : undefined;
    await appendAudit(db, { actorPersonId: p.approvedBy, actorRole: "sponsor", action: `category.${VERB[payload.op]}`, entityType: "category", entityId: categoryId!, reason: JSON.stringify({ name: n.name, version, proposedBy: action.initiatedBy, changes: diff }) }, keys);
    return { categoryId: categoryId!, versionId: ins.rows[0]!.id, version };
  }, now, keys);
}

export const rejectCategoryChange = (pool: Pool, p: { id: string; rejectedBy: string; reason?: string }, now = new Date(), keys: Keys = getKeys()) => rejectAction(pool, p, now, keys);

/** One value in plain words, for the approver's screen. */
function showValue(key: keyof CategoryData, v: unknown): string {
  if (key === "minPaise" || key === "typicalPaise" || key === "maxPaise") return formatRupees(v as number);
  if (key === "claimTypes") return (v as string[]).join(", ");
  if (typeof v === "boolean") return v ? "yes" : "no";
  if (key === "supportPeriod") return String(v).replaceAll("_", " ");
  if (key === "openFrom" || key === "openUntil") return v ? String(v) : "(no date)";
  if (key === "reviewCycle") return v ? String(v) : "(none: claims go to the approvers at once)";
  if (key === "reviewDay") return v == null ? "(none)" : String(v);
  return v === "" ? "(empty)" : `"${String(v)}"`;
}

/** A waiting request in plain words, for the approver's screen: every changed field as "old to new". */
export async function describeCategoryChange(db: Db, payload: CategoryPayload): Promise<string> {
  const cur = payload.categoryId ? await currentVersion(db, payload.categoryId) : null;
  switch (payload.op) {
    case "create": {
      const d = payload.data ?? {};
      return `Add "${d.name ?? "?"}" in ${d.group ?? "?"}, ${d.supportPeriod ? showValue("supportPeriod", d.supportPeriod) : "?"}: Min ${showValue("minPaise", d.minPaise ?? 0)}, Typical ${showValue("typicalPaise", d.typicalPaise ?? 0)}, Max ${showValue("maxPaise", d.maxPaise ?? 0)}; claim types ${(d.claimTypes ?? []).join(", ")}${d.health ? "; health" : ""}${d.emergency ? "; emergency" : ""}${d.openFrom || d.openUntil ? `; takes claims ${d.openFrom ?? "…"} to ${d.openUntil ?? "…"}` : ""}${d.quotationRequired ? "; quotation needed" : ""}${d.reviewCycle ? `; reviewed ${reviewCycleWords(d.reviewCycle, d.reviewDay ?? null)}` : ""}`;
    }
    case "retire": return `Retire "${cur?.name ?? "?"}": it will take no new claims`;
    case "restore": return `Reopen "${cur?.name ?? "?"}" for new claims`;
    default: {
      const d = payload.data ?? {};
      const changes = DATA_KEYS.filter((k) => d[k] !== undefined).map((k) => `${FIELD_LABELS[k]}: ${cur ? showValue(k, cur[k]) : "?"} to ${showValue(k, d[k])}`);
      return `Change "${cur?.name ?? "?"}": ${changes.join("; ")}`;
    }
  }
}
