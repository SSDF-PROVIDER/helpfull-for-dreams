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
 * Well-being (requirements v1.1, section 7). A student who is struggling sees where to get help now (the national
 * mental-health line and the emergency number), and may ask privately for someone from the fund to contact them.
 *
 * - Only the owners read a request. Approvers, sponsors who are not owners, admins and volunteers never see it.
 * - It is not linked to any claim and never changes a decision: asking for support neither helps nor harms a claim.
 * - Only what the student chose to write is kept, encrypted under their own key (erasing them makes it unreadable).
 *   The audit log records that a request was made or handled, never what it says.
 * - The fund does not diagnose or treat: the owner listens and points to professional help.
 */
/** How many a student may have open at a time is the `wellbeing_open_per_student` setting. */
export const WELLBEING = { messageMax: 1000, contactBy: ["phone", "email", "either"] as const } as const;
export type ContactBy = (typeof WELLBEING.contactBy)[number];
const FIELD = "wellbeing_message";

/** Where to get help at once. Shown before the form and after sending it. */
export const HELP_NOW = [
  { name: "Tele-MANAS (free, 24 hours, Government of India mental-health line)", phone: "14416", alt: "1-800-891-4416" },
  { name: "Emergency (police, ambulance, fire)", phone: "112", alt: null },
] as const;
/** The number for a risk to life (police, ambulance, fire). */
export const EMERGENCY_NUMBER = HELP_NOW[HELP_NOW.length - 1].phone;
/** "14416 or 112": the numbers to call at once, in words. */
export const helpNowNumbers = (): string => HELP_NOW.map((h) => h.phone).join(" or ");

export class WellbeingError extends DomainError {
  constructor(code: "invalid" | "not_found" | "too_many" | "not_allowed", message: string) {
    super(code, message, code === "not_found" ? 404 : code === "too_many" ? 429 : code === "not_allowed" ? 409 : 400);
  }
}

/** A student asks for someone to contact them. The owners are told that a request came in, never what it says. */
export async function requestSupport(pool: Pool, p: { personId: string; message: string; contactBy: ContactBy }, now = new Date(), keys: Keys = getKeys()): Promise<string> {
  const message = p.message.trim();
  if (message.length > WELLBEING.messageMax) throw new WellbeingError("invalid", `Write at most ${WELLBEING.messageMax} characters`);
  if (!WELLBEING.contactBy.includes(p.contactBy)) throw new WellbeingError("invalid", "Choose how we may contact you");
  return withTransaction(pool, async (db) => {
    const open = Number((await db.query<{ n: string }>("SELECT count(*) AS n FROM wellbeing_requests WHERE person_id = $1 AND status = 'open'", [p.personId])).rows[0]!.n);
    if (open >= (await currentRuleSet(db)).values.wellbeing_open_per_student) throw new WellbeingError("too_many", `Your earlier requests are still open: someone will contact you. If you need help now, call ${helpNowNumbers()}.`);
    // An empty message is fine: "please contact me" is enough. It is still stored encrypted, so nothing is in plain text.
    const enc = encryptValue(await dataKey(db, p.personId, keys), p.personId, FIELD, message);
    const id = (await db.query<{ id: string }>("INSERT INTO wellbeing_requests (person_id, message_enc, contact_by, created_at) VALUES ($1,$2,$3,$4) RETURNING id", [p.personId, enc, p.contactBy, now])).rows[0]!.id;
    await appendAudit(db, { actorPersonId: p.personId, actorRole: "student", action: "wellbeing.requested", entityType: "wellbeing_request", entityId: id }, keys);
    await notifyRole(db, "owner", { template: "wellbeing.request", dedupeKey: `wellbeing.request:${id}` }, now);
    return id;
  });
}

export interface WellbeingRequest {
  id: string; createdAt: Date; status: "open" | "contacted" | "closed"; contactBy: ContactBy; handledAt: Date | null;
  /** Null once the student's data was erased. */
  message: string | null; name: string | null; mobile: string | null; email: string | null;
}

/** For the owners: requests not yet closed (oldest first), then the last closed ones. Reading the list is audited. */
export async function listSupportRequests(db: Db, ownerPersonId: string, keys: Keys = getKeys()): Promise<WellbeingRequest[]> {
  const { rows } = await db.query<{ id: string; person_id: string; message_enc: string; contact_by: ContactBy; created_at: Date; status: WellbeingRequest["status"]; handled_at: Date | null }>(
    `(SELECT * FROM wellbeing_requests WHERE status <> 'closed' ORDER BY created_at)
     UNION ALL (SELECT * FROM wellbeing_requests WHERE status = 'closed' ORDER BY handled_at DESC LIMIT 20)`);
  const out: WellbeingRequest[] = [];
  for (const r of rows) {
    let message: string | null = null, f: Record<string, string | null> = {};
    try {
      message = decryptValue(await dataKey(db, r.person_id, keys), r.person_id, FIELD, r.message_enc);
      f = await getFields(db, r.person_id, ["name", "mobile", "email"], keys);
    } catch { /* the student's data was erased */ }
    out.push({ id: r.id, createdAt: r.created_at, status: r.status, contactBy: r.contact_by, handledAt: r.handled_at, message, name: f.name ?? null, mobile: f.mobile ?? null, email: f.email ?? null });
  }
  await appendAudit(db, { actorPersonId: ownerPersonId, actorRole: "owner", action: "wellbeing.list_viewed", entityType: "wellbeing_request", entityId: "list" }, keys);
  return out;
}

/** An owner marks a request contacted, or closed. It only moves forward; what was said in the call is not stored. */
export async function markSupportRequest(pool: Pool, p: { id: string; ownerPersonId: string; status: "contacted" | "closed" }, now = new Date(), keys: Keys = getKeys()): Promise<void> {
  await withTransaction(pool, async (db) => {
    const r = (await db.query<{ status: string }>("SELECT status FROM wellbeing_requests WHERE id = $1 FOR UPDATE", [p.id])).rows[0];
    if (!r) throw new WellbeingError("not_found", "Unknown request");
    if (r.status === "closed" || r.status === p.status) throw new WellbeingError("not_allowed", `It is already ${r.status}`);
    await db.query("UPDATE wellbeing_requests SET status = $2, handled_by = $3, handled_at = $4 WHERE id = $1", [p.id, p.status, p.ownerPersonId, now]);
    await appendAudit(db, { actorPersonId: p.ownerPersonId, actorRole: "owner", action: `wellbeing.${p.status}`, entityType: "wellbeing_request", entityId: p.id }, keys);
  });
}

/** How many requests wait for an owner (for the staff home page). */
export const openSupportRequests = async (db: Db): Promise<number> =>
  Number((await db.query<{ n: string }>("SELECT count(*) AS n FROM wellbeing_requests WHERE status = 'open'")).rows[0]!.n);
