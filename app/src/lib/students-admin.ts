import { ADMIN_STATUSES } from "./domain";
import type { AdminStatus } from "./domain";
import type { Pool } from "pg";
import type { Db } from "./db-types";
import { appendAudit } from "./audit";
import { getKeys } from "./crypto";
import type { Keys } from "./crypto";
import { normalizeForLookup } from "./crypto";
import { reconcileStudent } from "./lifecycle";
import { findPersonByLookup, getField, getFields, setField } from "./personal-data";
import { revokeAllSessions } from "./sessions";
import { approveAndExecute, assertMayInitiate, requestAction } from "./two-person";
import { withTransaction } from "./tx";

/**
 * Admin functions for student records (issue #30). An admin can search a student by ID, and change the ID,
 * passing year and status (always with a reason; the screens ask for a fresh authenticator code). A name
 * change needs a second admin or sponsor. Contact and bank details can NEVER be changed here: only the
 * student can, with a code and a 48 hour wait (and the database refuses anything else).
 */
export class StudentAdminError extends Error {
  constructor(
    public code: "reason_required" | "unknown_student" | "invalid" | "id_taken" | "contact_not_editable" | "status_not_allowed" | "erased" | "nothing_to_change",
    message: string,
  ) {
    super(message);
    this.name = "StudentAdminError";
  }
}

/** Statuses an admin can set by hand. GRADUATED and EXPIRED follow the dates (student lifecycle). */
export { ADMIN_STATUSES };
export type { AdminStatus };
const CONTACT_FIELDS = ["mobile", "email", "bank", "bank_account", "ifsc", "upi", "phone", "contact"];

export interface StudentRecord {
  personId: string; studentId: string | null; name: string | null; passingYear: number; status: string; source: string;
  onRollList: boolean; activatedAt: Date; accountStatus: string | null; erased: boolean;
}

async function recordOf(db: Db, personId: string, keys: Keys): Promise<StudentRecord | null> {
  const s = (await db.query<{ passing_year: number; status: string; source: string; activated_at: Date; on_roll: boolean; account_status: string | null; erased: boolean }>(
    `SELECT s.passing_year, s.status, s.source, s.activated_at, (r.person_id IS NOT NULL) AS on_roll, u.status AS account_status, (k.wrapped_key IS NULL) AS erased
       FROM students s JOIN person_keys k ON k.person_id = s.person_id LEFT JOIN roll_list_entries r ON r.person_id = s.person_id
       LEFT JOIN users u ON u.person_id = s.person_id AND u.role = 'student' WHERE s.person_id = $1`, [personId])).rows[0];
  if (!s) return null;
  const f = s.erased ? { student_id: null, name: null } : await getFields(db, personId, ["student_id", "name"], keys);
  return { personId, studentId: f.student_id, name: f.name, passingYear: s.passing_year, status: s.status, source: s.source, onRollList: s.on_roll, activatedAt: s.activated_at, accountStatus: s.account_status, erased: s.erased };
}

/** Looks a student up by their exact student ID (spaces and case do not matter). */
export async function findStudent(db: Db, studentId: string, keys: Keys = getKeys()): Promise<StudentRecord | null> {
  if (!normalizeForLookup(studentId)) return null;
  const personId = await findPersonByLookup(db, "student_id", studentId, keys);
  return personId ? recordOf(db, personId, keys) : null;
}

export const getStudent = (db: Db, personId: string, keys: Keys = getKeys()) => recordOf(db, personId, keys);

export async function studentCounts(db: Db): Promise<Record<string, number>> {
  const { rows } = await db.query<{ status: string; n: number }>("SELECT status, count(*)::int AS n FROM students GROUP BY status");
  return Object.fromEntries(rows.map((r) => [r.status, r.n]));
}

export interface EditInput { studentId?: string; passingYear?: number; status?: AdminStatus }
type Ctx = { ip?: string | null; device?: string | null; requestId?: string | null };

/** Changes a student's ID, passing year and/or status. Needs a reason. Audited with the old and new values (encrypted). */
export async function editStudent(
  pool: Pool, p: { adminId: string; personId: string; changes: Record<string, unknown>; reason: string }, ctx: Ctx = {}, now = new Date(), keys: Keys = getKeys(),
): Promise<{ changed: string[] }> {
  const bad = Object.keys(p.changes).filter((k) => CONTACT_FIELDS.includes(k.toLowerCase()));
  if (bad.length > 0) throw new StudentAdminError("contact_not_editable", "Contact and bank details can only be changed by the student, with a code and a 48 hour wait");
  const unknown = Object.keys(p.changes).filter((k) => !["studentId", "passingYear", "status"].includes(k));
  if (unknown.length > 0) throw new StudentAdminError("invalid", `Cannot change: ${unknown.join(", ")}`);
  if (!p.reason.trim()) throw new StudentAdminError("reason_required", "Say why you are changing this record");
  const c = p.changes as EditInput;
  if (c.passingYear !== undefined && (!Number.isInteger(c.passingYear) || c.passingYear < 2000 || c.passingYear > 2200)) throw new StudentAdminError("invalid", "Passing year is not a valid year");
  if (c.status !== undefined && !(ADMIN_STATUSES as readonly string[]).includes(c.status)) throw new StudentAdminError("status_not_allowed", "Graduated and expired follow the dates and cannot be set by hand");
  const newId = c.studentId?.trim();
  if (c.studentId !== undefined && (!newId || newId.length > 40)) throw new StudentAdminError("invalid", "Student ID is not valid");

  return withTransaction(pool, async (db) => {
    const cur = await recordOf(db, p.personId, keys);
    if (!cur) throw new StudentAdminError("unknown_student", "No such student");
    if (cur.erased) throw new StudentAdminError("erased", "This student's data was erased");
    const changes: Record<string, { before: unknown; after: unknown }> = {};
    const changed: string[] = [];

    if (newId !== undefined && normalizeForLookup(newId) !== normalizeForLookup(cur.studentId ?? "")) {
      const other = await findPersonByLookup(db, "student_id", newId, keys);
      if (other && other !== p.personId) throw new StudentAdminError("id_taken", "Another student already has that ID");
      await setField(db, p.personId, "student_id", newId, { lookup: true }, keys);
      changes.student_id = { before: cur.studentId, after: newId };
      changed.push("studentId");
    }
    if (c.passingYear !== undefined && c.passingYear !== cur.passingYear) {
      await db.query("UPDATE students SET passing_year = $2 WHERE person_id = $1", [p.personId, c.passingYear]);
      await db.query("UPDATE roll_list_entries SET passing_year = $2, updated_at = now() WHERE person_id = $1", [p.personId, c.passingYear]); // keeps the roll list in step so the next import does not undo it
      changes.passing_year = { before: cur.passingYear, after: c.passingYear };
      changed.push("passingYear");
    }
    if (c.status !== undefined && c.status !== cur.status) {
      await db.query("UPDATE students SET status = $2 WHERE person_id = $1", [p.personId, c.status]);
      await (await import("./recurring")).stopRecurringForStudent(db, p.personId, c.status, now, keys); // stops monthly repeats (#75)
      // suspended: cannot sign in, and signed out now. Dropped out: can still sign in to close bills.
      await db.query("UPDATE users SET status = $2 WHERE person_id = $1 AND role = 'student'", [p.personId, c.status === "suspended" ? "suspended" : "active"]);
      if (c.status === "suspended") await revokeAllSessions(db, p.personId, now);
      changes.status = { before: cur.status, after: c.status };
      changed.push("status");
    }
    if (changed.length === 0) throw new StudentAdminError("nothing_to_change", "Nothing was different");
    // a restored or re-dated student gets the status their dates call for (for example graduated again)
    if (changed.includes("passingYear") || (changed.includes("status") && c.status === "active")) await reconcileStudent(db, p.personId, now, keys);
    await appendAudit(db, { actorPersonId: p.adminId, actorRole: "admin", action: "student.edited", entityType: "student", entityId: p.personId, subjectPersonId: p.personId, changes, reason: p.reason.trim(), ip: ctx.ip, device: ctx.device, requestId: ctx.requestId }, keys);
    return { changed };
  });
}

/**
 * Asks to change a student's name. A second admin or a sponsor must approve. The new name is kept encrypted
 * with the student's other data until then.
 */
export async function proposeNameChange(
  pool: Pool, p: { adminId: string; personId: string; newName: string; reason: string }, now = new Date(), keys: Keys = getKeys(),
): Promise<string> {
  await assertMayInitiate(pool, "student.edit_name", p.adminId);
  if (!p.reason.trim()) throw new StudentAdminError("reason_required", "Say why the name is changing");
  const name = p.newName.trim();
  if (!name || name.length > 120) throw new StudentAdminError("invalid", "Enter the new name");
  return withTransaction(pool, async (db) => {
    const cur = await recordOf(db, p.personId, keys);
    if (!cur) throw new StudentAdminError("unknown_student", "No such student");
    if (cur.erased) throw new StudentAdminError("erased", "This student's data was erased");
    if (name === cur.name) throw new StudentAdminError("nothing_to_change", "That is already the name");
    await setField(db, p.personId, "pending_name", name, {}, keys);
    return requestAction(db, { kind: "student.edit_name", initiatedBy: p.adminId, subject: p.personId, payload: { personId: p.personId }, reason: p.reason.trim() }, now, keys);
  });
}

export async function approveNameChange(pool: Pool, p: { id: string; approvedBy: string }, now = new Date(), keys: Keys = getKeys()): Promise<void> {
  await approveAndExecute(pool, p, async (db, action) => {
    const personId = (action.payload as { personId: string }).personId;
    const next = await getField(db, personId, "pending_name", keys);
    if (!next) throw new StudentAdminError("nothing_to_change", "The proposed name is gone");
    const before = await getField(db, personId, "name", keys);
    await setField(db, personId, "name", next, {}, keys);
    await db.query("DELETE FROM personal_data WHERE person_id = $1 AND field = 'pending_name'", [personId]);
    await appendAudit(db, { actorPersonId: p.approvedBy, action: "student.name_changed", entityType: "student", entityId: personId, subjectPersonId: personId, changes: { name: { before, after: next } }, reason: `${action.reason ?? ""} (asked by ${action.initiatedBy})` }, keys);
  }, now, keys);
}

export interface AdminSummary { students: Record<string, number>; fallbackWaiting: number; recoveryWaiting: number; lastImport: { at: Date; summary: unknown } | null }

export async function adminSummary(db: Db): Promise<AdminSummary> {
  const n = async (sql: string) => (await db.query<{ n: number }>(sql)).rows[0]!.n;
  const last = (await db.query<{ confirmed_at: Date; summary: unknown }>("SELECT confirmed_at, summary FROM roll_list_batches WHERE status = 'confirmed' ORDER BY confirmed_at DESC LIMIT 1")).rows[0];
  return {
    students: await studentCounts(db),
    fallbackWaiting: await n("SELECT count(*)::int AS n FROM fallback_applications WHERE status = 'pending_review'"),
    recoveryWaiting: await n("SELECT count(*)::int AS n FROM account_recoveries WHERE status = 'pending_admin'"),
    lastImport: last ? { at: last.confirmed_at, summary: last.summary } : null,
  };
}
