import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { appendAudit } from "./audit";
import { getClaim } from "./claims";
import { getKeys } from "./crypto";
import type { Keys } from "./crypto";
import type { Db } from "./db-types";
import { DomainError } from "./domain-error";
import { messageBody } from "./messages";
import { notify, notifyRole } from "./notifications";
import { getFields } from "./personal-data";
import { DAY_MS } from "./time";
import { withTransaction } from "./tx";

/**
 * Help tickets (issue #53, plan v0 sections 11 and 14). A student opens one from the Help button on a claim (linked
 * to that claim) or on its own; "Not received" tickets (#63) are opened by `openTicket` with kind `not_received`.
 * Sponsors handle them: reply (ANSWERED), or close. The student may reply until it is closed (back to OPEN). Every
 * ticket must be answered within 30 days (the grievance officer's target); the daily job alerts the sponsors once
 * when one passes it. Tickets and their messages are kept as written.
 */
export class TicketError extends DomainError {
  declare code: "not_found" | "invalid" | "closed";
  constructor(code: TicketError["code"], message: string) { super(code, message, { not_found: 404, invalid: 400, closed: 409 }[code]); }
}

export const RESPONSE_DAYS = 30;
export const TICKET_KINDS = ["help", "not_received"] as const;
export type TicketKind = (typeof TICKET_KINDS)[number];
export type TicketStatus = "open" | "answered" | "closed";
/** How a status reads on screen. */
export const TICKET_WORDS: Record<TicketStatus, string> = { open: "Waiting for an answer", answered: "Answered", closed: "Closed" };

export interface Ticket {
  id: string; ref: string; studentPersonId: string; claimId: string | null; claimRef: string | null; kind: TicketKind; subject: string;
  status: TicketStatus; createdAt: Date; respondBy: Date; closedAt: Date | null;
}
export interface TicketMessage { id: number; at: Date; from: "student" | "sponsor" | "system"; body: string }

const COLS = `t.id, t.ref, t.student_person_id, t.claim_id, c.ref AS claim_ref, t.kind, t.subject, t.status, t.created_at, t.respond_by, t.closed_at`;
type Row = { id: string; ref: string; student_person_id: string; claim_id: string | null; claim_ref: string | null; kind: TicketKind; subject: string; status: TicketStatus; created_at: Date; respond_by: Date; closed_at: Date | null };
const toTicket = (r: Row): Ticket => ({
  id: r.id, ref: r.ref, studentPersonId: r.student_person_id, claimId: r.claim_id, claimRef: r.claim_ref, kind: r.kind, subject: r.subject,
  status: r.status, createdAt: r.created_at, respondBy: r.respond_by, closedAt: r.closed_at,
});
const FROM = "FROM tickets t LEFT JOIN claims c ON c.id = t.claim_id";

const subjectOf = (s: string | undefined): string => {
  const t = (s ?? "").trim();
  if (t.length < 3 || t.length > 200) throw new TicketError("invalid", "Give the ticket a short subject (3 to 200 characters)");
  return t;
};

async function getTicket(db: Db, id: string, o: { lock?: boolean } = {}): Promise<Ticket | null> {
  const r = (await db.query<Row>(`SELECT ${COLS} ${FROM} WHERE t.id = $1${o.lock ? " FOR UPDATE OF t" : ""}`, [id])).rows[0];
  return r ? toTicket(r) : null;
}

async function messagesOf(db: Db, ticketId: string): Promise<TicketMessage[]> {
  const { rows } = await db.query<{ id: string; created_at: Date; author_role: TicketMessage["from"]; body: string }>(
    "SELECT id, created_at, author_role, body FROM ticket_messages WHERE ticket_id = $1 ORDER BY id", [ticketId]);
  return rows.map((r) => ({ id: Number(r.id), at: r.created_at, from: r.author_role, body: r.body }));
}

/**
 * Opens a ticket in the caller's transaction (the Help button, and "Not received" from #63). A claim, if given, must
 * be the student's own. The sponsors are told.
 */
export async function openTicket(db: Db, p: { studentPersonId: string; claimId?: string | null; kind: TicketKind; subject: string; body: string; author?: "student" | "system" }, now: Date): Promise<Ticket> {
  const subject = subjectOf(p.subject), body = messageBody(p.body);
  if (!TICKET_KINDS.includes(p.kind)) throw new TicketError("invalid", "Unknown kind of ticket");
  if (p.claimId) {
    const c = await getClaim(db, p.claimId);
    if (!c || c.studentPersonId !== p.studentPersonId) throw new TicketError("not_found", "Unknown claim"); // never reveal another student's claim
  }
  const id = randomUUID();
  const ref = `TK-${String((await db.query<{ n: string }>("SELECT nextval('ticket_ref_seq') AS n")).rows[0]!.n).padStart(6, "0")}`;
  await db.query(
    "INSERT INTO tickets (id, ref, student_person_id, claim_id, kind, subject, created_at, respond_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)",
    [id, ref, p.studentPersonId, p.claimId ?? null, p.kind, subject, now, new Date(now.getTime() + RESPONSE_DAYS * DAY_MS)]);
  await db.query("INSERT INTO ticket_messages (ticket_id, author_person_id, author_role, body, created_at) VALUES ($1,$2,$3,$4,$5)",
    [id, p.studentPersonId, p.author ?? "student", body, now]);
  await notifyRole(db, "sponsor", { template: "ticket.opened", vars: { ticket: ref, subject }, dedupeKey: `ticket.opened:${id}` }, now);
  return (await getTicket(db, id))!;
}

/** The student opens a help ticket, about one of their claims or on its own. */
export const openHelpTicket = (pool: Pool, p: { studentPersonId: string; claimId?: string | null; subject: string; body: string }, now = new Date()) =>
  withTransaction(pool, (db) => openTicket(db, { ...p, kind: "help" }, now));

/** The student's tickets, newest first. */
export async function myTickets(db: Db, studentPersonId: string): Promise<Ticket[]> {
  return (await db.query<Row>(`SELECT ${COLS} ${FROM} WHERE t.student_person_id = $1 ORDER BY t.created_at DESC LIMIT 100`, [studentPersonId])).rows.map(toTicket);
}

/** A ticket with its messages, for the student who opened it. */
export async function studentTicket(db: Db, id: string, studentPersonId: string): Promise<{ ticket: Ticket; messages: TicketMessage[] }> {
  const t = await getTicket(db, id);
  if (!t || t.studentPersonId !== studentPersonId) throw new TicketError("not_found", "Unknown ticket");
  return { ticket: t, messages: await messagesOf(db, t.id) };
}

/** The student adds to their open ticket; it is open again for the sponsors, who are told. */
export async function studentReply(pool: Pool, p: { ticketId: string; studentPersonId: string; body: string }, now = new Date()): Promise<Ticket> {
  const body = messageBody(p.body);
  return withTransaction(pool, async (db) => {
    const t = await getTicket(db, p.ticketId, { lock: true });
    if (!t || t.studentPersonId !== p.studentPersonId) throw new TicketError("not_found", "Unknown ticket");
    if (t.status === "closed") throw new TicketError("closed", "This ticket is closed. Open a new one if you still need help.");
    await db.query("INSERT INTO ticket_messages (ticket_id, author_person_id, author_role, body, created_at) VALUES ($1,$2,'student',$3,$4)", [t.id, p.studentPersonId, body, now]);
    if (t.status !== "open") await db.query("UPDATE tickets SET status = 'open' WHERE id = $1", [t.id]);
    await notifyRole(db, "sponsor", { template: "ticket.student_replied", vars: { ticket: t.ref }, dedupeKey: `ticket.student_replied:${t.id}:${now.getTime()}` }, now);
    return (await getTicket(db, t.id))!;
  });
}

/** The sponsors' list: open first (waiting longest for an answer), then answered, then the last closed ones. */
export async function sponsorTickets(db: Db, now = new Date()): Promise<(Ticket & { overdue: boolean })[]> {
  const { rows } = await db.query<Row>(
    `SELECT ${COLS} ${FROM} WHERE t.status <> 'closed' OR t.closed_at > $1::timestamptz - interval '30 days'
      ORDER BY CASE t.status WHEN 'open' THEN 0 WHEN 'answered' THEN 1 ELSE 2 END, t.respond_by, t.ref LIMIT 300`, [now]);
  return rows.map(toTicket).map((t) => ({ ...t, overdue: t.status !== "closed" && t.respondBy <= now }));
}

/** A ticket for a sponsor: with the student's name and ID (sponsors may see them) and its messages. Opening it is audited. */
export async function sponsorTicket(pool: Pool, id: string, sponsorPersonId: string, keys: Keys = getKeys()): Promise<{ ticket: Ticket; messages: TicketMessage[]; student: { name: string | null; studentId: string | null } }> {
  return withTransaction(pool, async (db) => {
    const t = await getTicket(db, id);
    if (!t) throw new TicketError("not_found", "Unknown ticket");
    const f = await getFields(db, t.studentPersonId, ["name", "student_id"], keys).catch(() => ({ name: null, student_id: null }));
    await appendAudit(db, { actorPersonId: sponsorPersonId, actorRole: "sponsor", action: "view", entityType: "ticket", entityId: t.id, subjectPersonId: t.studentPersonId }, keys);
    return { ticket: t, messages: await messagesOf(db, t.id), student: { name: f.name, studentId: f.student_id } };
  });
}

/** A sponsor answers: the ticket is ANSWERED and the student is told. */
export async function sponsorReply(pool: Pool, p: { ticketId: string; sponsorPersonId: string; body: string }, now = new Date()): Promise<Ticket> {
  const body = messageBody(p.body);
  return withTransaction(pool, async (db) => {
    const t = await getTicket(db, p.ticketId, { lock: true });
    if (!t) throw new TicketError("not_found", "Unknown ticket");
    if (t.status === "closed") throw new TicketError("closed", "This ticket is closed");
    await db.query("INSERT INTO ticket_messages (ticket_id, author_person_id, author_role, body, created_at) VALUES ($1,$2,'sponsor',$3,$4)", [t.id, p.sponsorPersonId, body, now]);
    await db.query("UPDATE tickets SET status = 'answered' WHERE id = $1", [t.id]);
    await notify(db, { personId: t.studentPersonId, template: "ticket.answered", vars: { ticket: t.ref }, dedupeKey: `ticket.answered:${t.id}:${now.getTime()}` }, now);
    return (await getTicket(db, t.id))!;
  });
}

/** A sponsor closes the ticket, with a last word to the student if they like; it stays closed. */
export async function closeTicket(pool: Pool, p: { ticketId: string; sponsorPersonId: string; body?: string }, now = new Date(), keys: Keys = getKeys()): Promise<Ticket> {
  const last = p.body?.trim() ? messageBody(p.body) : null;
  return withTransaction(pool, async (db) => {
    const t = await getTicket(db, p.ticketId, { lock: true });
    if (!t) throw new TicketError("not_found", "Unknown ticket");
    if (t.status === "closed") throw new TicketError("closed", "This ticket is already closed");
    if (last) await db.query("INSERT INTO ticket_messages (ticket_id, author_person_id, author_role, body, created_at) VALUES ($1,$2,'sponsor',$3,$4)", [t.id, p.sponsorPersonId, last, now]);
    await db.query("UPDATE tickets SET status = 'closed', closed_at = $2, closed_by = $3 WHERE id = $1", [t.id, now, p.sponsorPersonId]);
    await appendAudit(db, { actorPersonId: p.sponsorPersonId, actorRole: "sponsor", action: "ticket.closed", entityType: "ticket", entityId: t.id, subjectPersonId: t.studentPersonId }, keys);
    await notify(db, { personId: t.studentPersonId, template: "ticket.closed", vars: { ticket: t.ref }, dedupeKey: `ticket.closed:${t.id}` }, now);
    return (await getTicket(db, t.id))!;
  });
}

/** Daily: each ticket past its 30 days without being closed is raised with the sponsors, once. */
export async function alertOverdueTickets(pool: Pool, now = new Date()): Promise<{ alerted: number }> {
  return withTransaction(pool, async (db) => {
    const { rows } = await db.query<{ id: string; ref: string }>(
      "UPDATE tickets SET overdue_alerted_at = $1 WHERE status <> 'closed' AND respond_by <= $1 AND overdue_alerted_at IS NULL RETURNING id, ref", [now]);
    for (const r of rows) await notifyRole(db, "sponsor", { template: "ticket.overdue", vars: { ticket: r.ref, days: String(RESPONSE_DAYS) }, dedupeKey: `ticket.overdue:${r.id}` }, now);
    return { alerted: rows.length };
  });
}
