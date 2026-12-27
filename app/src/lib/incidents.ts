import type { Pool } from "pg";
import { appendAudit } from "./audit";
import { decryptValue, encryptValue, getKeys } from "./crypto";
import type { Keys } from "./crypto";
import type { Db } from "./db-types";
import { DomainError } from "./domain-error";
import { notifyRole } from "./notifications";
import { dataKey, getFields } from "./personal-data";
import { currentRuleSet } from "./settings";
import { withTransaction } from "./tx";

/**
 * Incidents (requirements v1.1, FR-15 and section 7: "documenting threats or harassment through a proportionate
 * process", "confidential referral and incident handling separate from approval"). Anyone, a student or someone on
 * the team, reports a threat, harassment, a safety or a privacy problem. Only the owners read reports and record
 * what they did, in order, until they close it.
 *
 * - Apart from claims: an incident is linked to no claim, and no decision reads it. It never changes funding by itself.
 * - The report and every note are encrypted under the REPORTER's key, so erasing the reporter makes all of it
 *   unreadable. The audit log records that it was reported, viewed or handled, never what it says.
 * - How many one person may have open at a time is the `incident_open_per_reporter` setting.
 */
export const INCIDENT_KINDS = {
  threat: "A threat",
  harassment: "Harassment or abuse",
  safety: "A safety problem",
  privacy: "A privacy problem (personal details seen or shared wrongly)",
  other: "Something else",
} as const;
export type IncidentKind = keyof typeof INCIDENT_KINDS;
export const INCIDENT_TEXT = { reportMin: 10, reportMax: 2000, noteMin: 3, noteMax: 2000 } as const;
export type IncidentStatus = "open" | "in_progress" | "closed";
const REPORT = "incident_report", NOTE = "incident_note";

export class IncidentError extends DomainError {
  constructor(code: "invalid" | "not_found" | "too_many" | "not_allowed", message: string) {
    super(code, message, code === "not_found" ? 404 : code === "too_many" ? 429 : code === "not_allowed" ? 409 : 400);
  }
}

const text = (s: string, what: string, min: number, max: number): string => {
  const t = s.trim();
  if (t.length < min || t.length > max) throw new IncidentError("invalid", `Write ${what} (${min} to ${max} characters)`);
  return t;
};

/** Someone reports an incident. The owners are told that one came in, never what it says. Returns its id. */
export async function reportIncident(
  pool: Pool, p: { personId: string; reporterRole: "student" | "staff"; kind: IncidentKind; report: string }, now = new Date(), keys: Keys = getKeys(),
): Promise<string> {
  if (!(p.kind in INCIDENT_KINDS)) throw new IncidentError("invalid", "Choose what kind of incident it is");
  const report = text(p.report, "what happened", INCIDENT_TEXT.reportMin, INCIDENT_TEXT.reportMax);
  return withTransaction(pool, async (db) => {
    await db.query("SELECT 1 FROM persons WHERE id = $1 FOR UPDATE", [p.personId]); // two reports at once take turns, so the limit holds
    const open = Number((await db.query<{ n: string }>("SELECT count(*) AS n FROM incidents WHERE reporter_person_id = $1 AND status <> 'closed'", [p.personId])).rows[0]!.n);
    if (open >= (await currentRuleSet(db)).values.incident_open_per_reporter) throw new IncidentError("too_many", "Your earlier reports are still open: the fund's founders are looking at them.");
    const enc = encryptValue(await dataKey(db, p.personId, keys), p.personId, REPORT, report);
    const id = (await db.query<{ id: string }>(
      "INSERT INTO incidents (reporter_person_id, reporter_role, kind, report_enc, created_at) VALUES ($1,$2,$3,$4,$5) RETURNING id", [p.personId, p.reporterRole, p.kind, enc, now])).rows[0]!.id;
    await appendAudit(db, { actorPersonId: p.personId, actorRole: p.reporterRole === "student" ? "student" : "staff", action: "incident.reported", entityType: "incident", entityId: id }, keys);
    await notifyRole(db, "owner", { template: "incident.reported", dedupeKey: `incident.reported:${id}` }, now);
    return id;
  });
}

export interface MyIncident { id: string; kind: IncidentKind; createdAt: Date; status: IncidentStatus }

/** The reporter's own reports: the kind and how far it got (the owners' notes stay with the owners). */
export async function myIncidents(db: Db, personId: string): Promise<MyIncident[]> {
  const { rows } = await db.query<{ id: string; kind: IncidentKind; created_at: Date; status: IncidentStatus }>(
    "SELECT id, kind, created_at, status FROM incidents WHERE reporter_person_id = $1 ORDER BY created_at DESC LIMIT 20", [personId]);
  return rows.map((r) => ({ id: r.id, kind: r.kind, createdAt: r.created_at, status: r.status }));
}

export interface IncidentNote { by: string; note: string | null; statusTo: IncidentStatus | null; at: Date }
export interface Incident {
  id: string; kind: IncidentKind; reporterRole: "student" | "staff"; createdAt: Date; status: IncidentStatus;
  /** Null once the reporter's data was erased. */
  report: string | null; reporterName: string | null; reporterEmail: string | null;
  notes: IncidentNote[];
}

/** For the owners: reports not yet closed (oldest first), then the last closed ones. Reading the list is audited. */
export async function listIncidents(db: Db, ownerPersonId: string, keys: Keys = getKeys()): Promise<Incident[]> {
  const { rows } = await db.query<{ id: string; reporter_person_id: string; reporter_role: "student" | "staff"; kind: IncidentKind; report_enc: string; created_at: Date; status: IncidentStatus }>(
    `(SELECT id, reporter_person_id, reporter_role, kind, report_enc, created_at, status FROM incidents WHERE status <> 'closed' ORDER BY created_at)
     UNION ALL (SELECT id, reporter_person_id, reporter_role, kind, report_enc, created_at, status FROM incidents WHERE status = 'closed' ORDER BY status_changed_at DESC LIMIT 20)`);
  const out: Incident[] = [];
  for (const r of rows) {
    let key: Buffer | null = null, f: Record<string, string | null> = {};
    try {
      key = await dataKey(db, r.reporter_person_id, keys);
      f = await getFields(db, r.reporter_person_id, ["name", "email"], keys);
    } catch { /* the reporter's data was erased */ }
    const read = (purpose: string, enc: string): string | null => {
      try { return key ? decryptValue(key, r.reporter_person_id, purpose, enc) : null; } catch { return null; }
    };
    const notes = (await db.query<{ written_by: string; note_enc: string; status_to: IncidentStatus | null; written_at: Date }>(
      "SELECT written_by, note_enc, status_to, written_at FROM incident_notes WHERE incident_id = $1 ORDER BY written_at", [r.id])).rows;
    const by = new Map<string, string>();
    for (const n of notes) if (!by.has(n.written_by)) by.set(n.written_by, (await getFields(db, n.written_by, ["name"], keys).catch(() => ({ name: null }))).name ?? "?");
    out.push({
      id: r.id, kind: r.kind, reporterRole: r.reporter_role, createdAt: r.created_at, status: r.status,
      report: read(REPORT, r.report_enc), reporterName: f.name ?? null, reporterEmail: f.email ?? null,
      notes: notes.map((n) => ({ by: by.get(n.written_by)!, note: read(NOTE, n.note_enc), statusTo: n.status_to, at: n.written_at })),
    });
  }
  await appendAudit(db, { actorPersonId: ownerPersonId, actorRole: "owner", action: "incident.list_viewed", entityType: "incident", entityId: "list" }, keys);
  return out;
}

/**
 * An owner records what they did, and may move the report on (in progress, or closed). It only moves forward; closing
 * needs a note saying how it ended. The note is encrypted under the reporter's key, like the report.
 */
export async function addIncidentNote(
  pool: Pool, p: { id: string; ownerPersonId: string; note: string; statusTo?: "in_progress" | "closed" }, now = new Date(), keys: Keys = getKeys(),
): Promise<void> {
  const note = text(p.note, "what was done", INCIDENT_TEXT.noteMin, INCIDENT_TEXT.noteMax);
  await withTransaction(pool, async (db) => {
    const r = (await db.query<{ reporter_person_id: string; status: IncidentStatus }>("SELECT reporter_person_id, status FROM incidents WHERE id = $1 FOR UPDATE", [p.id])).rows[0];
    if (!r) throw new IncidentError("not_found", "Unknown incident");
    if (r.status === "closed") throw new IncidentError("not_allowed", "This incident is closed");
    if (p.statusTo && p.statusTo === r.status) throw new IncidentError("not_allowed", "It is already in progress");
    // The reporter's data was erased: nothing more can be written to the report; it can only be closed.
    const enc = await dataKey(db, r.reporter_person_id, keys).then((k) => encryptValue(k, r.reporter_person_id, NOTE, note), () => null);
    if (enc === null && p.statusTo !== "closed") throw new IncidentError("not_allowed", "The reporter's data was erased: nothing more can be written to this report. Close it.");
    if (enc !== null) await db.query("INSERT INTO incident_notes (incident_id, written_by, note_enc, status_to, written_at) VALUES ($1,$2,$3,$4,$5)", [p.id, p.ownerPersonId, enc, p.statusTo ?? null, now]);
    if (p.statusTo) await db.query("UPDATE incidents SET status = $2, status_changed_at = $3 WHERE id = $1", [p.id, p.statusTo, now]);
    await appendAudit(db, { actorPersonId: p.ownerPersonId, actorRole: "owner", action: p.statusTo ? `incident.${p.statusTo}` : "incident.noted", entityType: "incident", entityId: p.id }, keys);
  });
}

/** How many reports wait for an owner (for the staff home page). */
export const openIncidents = async (db: Db): Promise<number> =>
  Number((await db.query<{ n: string }>("SELECT count(*) AS n FROM incidents WHERE status = 'open'")).rows[0]!.n);
