import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes } from "node:crypto";
import { parse } from "csv-parse/sync";
import type { Pool } from "pg";
import type { Db } from "./db-types";
import { appendAudit } from "./audit";
import { getKeys } from "./crypto";
import type { Keys } from "./crypto";
import { reconcileStudent } from "./lifecycle";
import { isEmail, maskId, nameKey, normalizeEmail, normalizeMobile, normalizeSecret } from "./identity";
import { createPerson, findPersonByLookup, getFields, setField } from "./personal-data";
import { withTransaction } from "./tx";

/**
 * Roll-list import (issue #21). The college CSV is staged encrypted, previewed with
 * a report, then applied on confirm. Student details are stored as personal data
 * under each person's key; the batch summary holds counts only.
 */
export class RollListError extends Error {
  constructor(public code: "bad_csv" | "unknown_batch" | "not_previewable" | "reason_required" | "changed_file", message: string) {
    super(message);
    this.name = "RollListError";
  }
}

const ALIASES: Record<string, string[]> = {
  student_id: ["student_id", "studentid", "id", "register_no", "register_number", "roll_no", "roll_number"],
  name: ["name", "student_name", "full_name"],
  passing_year: ["passing_year", "passout_year", "year_of_passing", "passing"],
  second_secret: ["second_secret", "dob", "date_of_birth", "admission_number", "admission_no"],
  mobile: ["mobile", "mobile_number", "phone"],
  email: ["email", "college_email"],
};
const MAX_ROWS = 20_000;

export interface RollRow {
  line: number; // line in the file (header = 1)
  studentId: string;
  name: string;
  passingYear: number;
  secondSecret: string | null;
  mobile: string | null;
  email: string | null;
}
export interface RowIssue { line: number; id: string; message: string }

export function parseRollCsv(text: string): { rows: RollRow[]; issues: RowIssue[] } {
  let records: Record<string, string>[];
  try {
    records = parse(text, {
      columns: (h: string[]) => h.map((x) => x.trim().toLowerCase().replace(/[\s-]+/g, "_")),
      skip_empty_lines: true, trim: true, bom: true, relax_column_count: false,
    });
  } catch (e) {
    throw new RollListError("bad_csv", `The file could not be read as CSV: ${(e as Error).message}`);
  }
  if (records.length === 0) throw new RollListError("bad_csv", "The file has no rows");
  if (records.length > MAX_ROWS) throw new RollListError("bad_csv", `The file has more than ${MAX_ROWS} rows`);

  const headers = Object.keys(records[0]!);
  const col: Record<string, string | undefined> = {};
  for (const [field, names] of Object.entries(ALIASES)) col[field] = names.find((n) => headers.includes(n));
  for (const required of ["student_id", "name", "passing_year"]) {
    if (!col[required]) throw new RollListError("bad_csv", `Missing a "${required}" column`);
  }

  const rows: RollRow[] = [];
  const issues: RowIssue[] = [];
  const seen = new Set<string>();
  records.forEach((rec, i) => {
    const line = i + 2;
    const get = (f: string) => (col[f] ? (rec[col[f]!] ?? "").trim() : "");
    const studentId = get("student_id");
    const bad = (message: string) => issues.push({ line, id: maskId(studentId || "?"), message });
    if (!studentId) return bad("missing student ID");
    if (studentId.length > 40) return bad("student ID is too long");
    if (!get("name")) return bad("missing name");
    const year = Number(get("passing_year"));
    if (!Number.isInteger(year) || year < 2000 || year > 2200) return bad("passing year is not a valid year");
    const idKey = studentId.toLowerCase().replace(/\s+/g, "");
    if (seen.has(idKey)) return bad("student ID appears more than once in the file");
    const mobileRaw = get("mobile");
    const mobile = mobileRaw ? normalizeMobile(mobileRaw) : null;
    if (mobileRaw && !mobile) return bad("mobile number is not a valid Indian mobile number");
    const emailRaw = get("email");
    if (emailRaw && !isEmail(emailRaw)) return bad("email is not valid");
    seen.add(idKey);
    rows.push({
      line, studentId, name: get("name"), passingYear: year,
      secondSecret: get("second_secret") ? normalizeSecret(get("second_secret")) : null,
      mobile, email: emailRaw ? normalizeEmail(emailRaw) : null,
    });
  });
  return { rows, issues };
}

// The staged file is encrypted with a key derived from the master key, so no student detail sits in clear.
const stagingKey = (keys: Keys): Buffer => Buffer.from(hkdfSync("sha256", keys.master, Buffer.alloc(0), "ssdf-rolllist-staging", 32));
function sealText(keys: Keys, text: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", stagingKey(keys), iv);
  const ct = Buffer.concat([c.update(text, "utf8"), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]).toString("base64");
}
function openText(keys: Keys, sealed: string): string {
  const b = Buffer.from(sealed, "base64");
  const d = createDecipheriv("aes-256-gcm", stagingKey(keys), b.subarray(0, 12));
  d.setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString("utf8");
}

type Existing = { personId: string; passingYear: number; name: string; secret: string | null; mobile: string | null; email: string | null };

async function existingEntry(db: Db, studentId: string, keys: Keys): Promise<Existing | null> {
  const personId = await findPersonByLookup(db, "student_id", studentId, keys);
  if (!personId) return null;
  const entry = await db.query<{ passing_year: number }>("SELECT passing_year FROM roll_list_entries WHERE person_id = $1", [personId]);
  if (!entry.rows[0]) return null;
  const f = await getFields(db, personId, ["name", "second_secret", "roll_mobile", "roll_email"], keys);
  return { personId, passingYear: entry.rows[0].passing_year, name: f.name ?? "", secret: f.second_secret, mobile: f.roll_mobile, email: f.roll_email };
}

function changedFields(row: RollRow, e: Existing): string[] {
  const out: string[] = [];
  if (nameKey(row.name) !== nameKey(e.name)) out.push("name");
  if (row.passingYear !== e.passingYear) out.push("passing_year");
  if ((row.secondSecret ?? null) !== (e.secret ?? null)) out.push("second_secret");
  if ((row.mobile ?? null) !== (e.mobile ?? null)) out.push("mobile");
  if ((row.email ?? null) !== (e.email ?? null)) out.push("email");
  return out;
}

export interface Report {
  total: number;
  valid: number;
  newStudents: number;
  changed: { line: number; id: string; fields: string[] }[];
  unchanged: number;
  notInFile: number;
  withoutSecondSecret: number;
  /** Every row that cannot be imported, with the reason. */
  unmatched: RowIssue[];
  needsReason: boolean;
}

async function analyse(db: Db, text: string, keys: Keys): Promise<Report> {
  const { rows, issues } = parseRollCsv(text);
  const changed: Report["changed"] = [];
  let newStudents = 0, unchanged = 0;
  const present = new Set<string>();
  for (const r of rows) {
    const e = await existingEntry(db, r.studentId, keys);
    if (!e) { newStudents++; continue; }
    present.add(e.personId);
    const fields = changedFields(r, e);
    if (fields.length === 0) unchanged++;
    else changed.push({ line: r.line, id: maskId(r.studentId), fields });
  }
  const all = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM roll_list_entries");
  return {
    total: rows.length + issues.length,
    valid: rows.length,
    newStudents,
    changed,
    unchanged,
    notInFile: (all.rows[0]?.n ?? 0) - present.size,
    withoutSecondSecret: rows.filter((r) => !r.secondSecret).length,
    unmatched: issues,
    needsReason: changed.some((c) => c.fields.includes("passing_year")),
  };
}

const sha = (t: string) => createHash("sha256").update(t).digest("hex");

/** Stage and analyse a file. Nothing is applied yet. */
export async function previewImport(
  pool: Pool, p: { csv: string; uploadedBy: string }, ctx: { ip?: string | null; device?: string | null; requestId?: string | null } = {}, keys: Keys = getKeys(),
): Promise<{ batchId: string; report: Report }> {
  const report = await analyse(pool, p.csv, keys);
  return withTransaction(pool, async (db) => {
    const summary = { total: report.total, valid: report.valid, new: report.newStudents, changed: report.changed.length, unchanged: report.unchanged, errors: report.unmatched.length };
    const { rows } = await db.query<{ id: string }>(
      "INSERT INTO roll_list_batches (uploaded_by, file_sha256, file_enc, summary) VALUES ($1, $2, $3, $4) RETURNING id",
      [p.uploadedBy, sha(p.csv), sealText(keys, p.csv), JSON.stringify(summary)],
    );
    await appendAudit(db, { actorPersonId: p.uploadedBy, actorRole: "admin", action: "rolllist.preview", entityType: "roll_list_batch", entityId: rows[0]!.id, reason: JSON.stringify(summary), ip: ctx.ip, device: ctx.device, requestId: ctx.requestId }, keys);
    return { batchId: rows[0]!.id, report };
  });
}

/**
 * Apply a previewed file. New students get a person record; changed rows are updated and each
 * change is audited (values encrypted). Changing a passing year needs a reason. Students missing
 * from the file are left untouched and only counted.
 */
export async function confirmImport(
  pool: Pool, p: { batchId: string; confirmedBy: string; reason?: string }, ctx: { ip?: string | null; device?: string | null; requestId?: string | null } = {}, keys: Keys = getKeys(),
): Promise<{ created: number; updated: number; unchanged: number }> {
  return withTransaction(pool, async (db) => {
    const b = await db.query<{ file_enc: string | null; file_sha256: string; status: string }>(
      "SELECT file_enc, file_sha256, status FROM roll_list_batches WHERE id = $1 FOR UPDATE", [p.batchId],
    );
    if (!b.rows[0]) throw new RollListError("unknown_batch", "Unknown import");
    if (b.rows[0].status !== "preview" || !b.rows[0].file_enc) throw new RollListError("not_previewable", "This import was already applied or discarded");
    const text = openText(keys, b.rows[0].file_enc);
    if (sha(text) !== b.rows[0].file_sha256) throw new RollListError("changed_file", "The staged file does not match its fingerprint");

    const { rows } = parseRollCsv(text);
    const plan: { row: RollRow; existing: Existing | null; fields: string[] }[] = [];
    for (const row of rows) {
      const existing = await existingEntry(db, row.studentId, keys);
      plan.push({ row, existing, fields: existing ? changedFields(row, existing) : [] });
    }
    if (plan.some((x) => x.fields.includes("passing_year")) && !p.reason?.trim()) {
      throw new RollListError("reason_required", "A reason is needed because some passing years change");
    }

    let created = 0, updated = 0, unchanged = 0;
    for (const { row, existing, fields } of plan) {
      if (!existing) {
        const personId = await createPerson(db, keys);
        await setField(db, personId, "student_id", row.studentId, { lookup: true }, keys);
        await setField(db, personId, "name", row.name, {}, keys);
        if (row.secondSecret) await setField(db, personId, "second_secret", row.secondSecret, {}, keys);
        if (row.mobile) await setField(db, personId, "roll_mobile", row.mobile, {}, keys);
        if (row.email) await setField(db, personId, "roll_email", row.email, {}, keys);
        await db.query(
          "INSERT INTO roll_list_entries (person_id, passing_year, has_second_secret, has_mobile, first_batch, last_batch) VALUES ($1,$2,$3,$4,$5,$5)",
          [personId, row.passingYear, row.secondSecret !== null, row.mobile !== null, p.batchId],
        );
        created++;
        continue;
      }
      if (fields.length === 0) {
        await db.query("UPDATE roll_list_entries SET last_batch = $2 WHERE person_id = $1", [existing.personId, p.batchId]);
        unchanged++;
        continue;
      }
      const changes: Record<string, { before: unknown; after: unknown }> = {};
      const set = async (f: string, v: string | null, before: string | null, lookup = false) => {
        changes[f] = { before, after: v };
        if (v !== null) await setField(db, existing.personId, f, v, { lookup }, keys);
        else await db.query("DELETE FROM personal_data WHERE person_id = $1 AND field = $2", [existing.personId, f]);
      };
      if (fields.includes("name")) await set("name", row.name, existing.name);
      if (fields.includes("second_secret")) await set("second_secret", row.secondSecret, existing.secret);
      if (fields.includes("mobile")) await set("roll_mobile", row.mobile, existing.mobile);
      if (fields.includes("email")) await set("roll_email", row.email, existing.email);
      if (fields.includes("passing_year")) {
        changes.passing_year = { before: existing.passingYear, after: row.passingYear };
        await db.query("UPDATE students SET passing_year = $2 WHERE person_id = $1", [existing.personId, row.passingYear]);
        await reconcileStudent(db, existing.personId, new Date(), keys); // a year-back (or a later year) changes the status
      }
      await db.query(
        "UPDATE roll_list_entries SET passing_year = $2, has_second_secret = $3, has_mobile = $4, last_batch = $5, updated_at = now() WHERE person_id = $1",
        [existing.personId, row.passingYear, row.secondSecret !== null, row.mobile !== null, p.batchId],
      );
      await appendAudit(db, {
        actorPersonId: p.confirmedBy, actorRole: "admin", action: "rolllist.update", entityType: "student", entityId: existing.personId,
        subjectPersonId: existing.personId, changes, reason: fields.includes("passing_year") ? p.reason : "roll list import",
        ip: ctx.ip, device: ctx.device, requestId: ctx.requestId,
      }, keys);
      updated++;
    }

    await db.query("UPDATE roll_list_batches SET status = 'confirmed', confirmed_by = $2, confirmed_at = now(), file_enc = NULL WHERE id = $1", [p.batchId, p.confirmedBy]);
    await appendAudit(db, {
      actorPersonId: p.confirmedBy, actorRole: "admin", action: "rolllist.import", entityType: "roll_list_batch", entityId: p.batchId,
      reason: JSON.stringify({ created, updated, unchanged }), ip: ctx.ip, device: ctx.device, requestId: ctx.requestId,
    }, keys);
    return { created, updated, unchanged };
  });
}

/** Admin discards a previewed file without applying it. */
export async function discardImport(pool: Pool, batchId: string, by: string, keys: Keys = getKeys()): Promise<void> {
  await withTransaction(pool, async (db) => {
    const r = await db.query("UPDATE roll_list_batches SET status = 'discarded', file_enc = NULL WHERE id = $1 AND status = 'preview' RETURNING id", [batchId]);
    if (r.rows.length === 0) throw new RollListError("not_previewable", "This import was already applied or discarded");
    await appendAudit(db, { actorPersonId: by, actorRole: "admin", action: "rolllist.discard", entityType: "roll_list_batch", entityId: batchId }, keys);
  });
}
