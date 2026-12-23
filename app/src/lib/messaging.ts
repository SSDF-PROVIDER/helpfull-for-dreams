import type { Pool } from "pg";
import type { Db } from "./db-types";
import { logView } from "./audit";
import { getClaim, transition } from "./claims";
import type { Claim } from "./claims";
import { decryptValue, encryptValue, getKeys } from "./crypto";
import type { Keys } from "./crypto";
import { DomainError } from "./domain-error";
import { notify, notifyRole } from "./notifications";
import { dataKey, KeyDestroyedError } from "./personal-data";
import type { RequestCtx } from "./request-context";
import { currentRuleSet } from "./settings";
import { deadlineAfterDays } from "./time";
import { withTransaction } from "./tx";
import { rolesOf } from "./users";

/**
 * Messages and help tickets (issue #53, plan sections 11 and 13). Two kinds of conversation, one way of storing them:
 *  - the claim's own THREAD between the student and the claim's approver (the only way an approver reaches a student: contact details
 *    are hidden from approvers), which sponsors may also join; and
 *  - a help TICKET, opened by the student on one of their claims and answered by the sponsors, with a target date to answer by.
 * Every message is stored once and never changed, with its words encrypted under the STUDENT's key whoever wrote them, so erasing the
 * student's key erases the conversation too. Notifications say that a message exists, never what it says.
 */
/** The most a message can be, in characters, and the most a request may carry (the words in UTF-8 plus room for the JSON around them). */
export const MESSAGE_LIMITS = { bodyMax: 2000, requestBytesMax: 4 * 2000 + 1024 } as const;
export const TICKET_KINDS = ["help", "not_received"] as const;
export type TicketKind = (typeof TICKET_KINDS)[number];
export type TicketStatus = "open" | "answered" | "closed";
export type MessageRole = "student" | "approver" | "sponsor";
export interface Speaker { personId: string; role: MessageRole }

const FIELD = "message"; // what the words are encrypted as (the key's context)

export class MessageError extends DomainError {
  declare code: "not_found" | "no_text" | "message_too_long" | "ticket_closed" | "already_open" | "erased" | "not_waiting";
  constructor(code: MessageError["code"], message: string, status = 400, extra: Record<string, unknown> = {}) { super(code, message, status, extra); }
}

export interface Message { id: string; fromRole: MessageRole; mine: boolean; /** null when the student's key was erased. */ body: string | null; sentAt: Date }
export interface Ticket {
  id: string; claimId: string; claimRef: string; studentPersonId: string; kind: TicketKind; status: TicketStatus;
  createdAt: Date; dueAt: Date; firstAnsweredAt: Date | null; closedAt: Date | null;
}

const clean = (body: unknown): string => {
  const text = typeof body === "string" ? body.trim() : "";
  if (text.length === 0) throw new MessageError("no_text", "Please write a message");
  if (text.length > MESSAGE_LIMITS.bodyMax) throw new MessageError("message_too_long", `A message can be at most ${MESSAGE_LIMITS.bodyMax} characters`);
  return text;
};

/** Whether this person may use the claim's thread. A student only their own; an approver only the claim's current approver; a sponsor any. */
async function mayUseThread(db: Db, claim: Claim, who: Speaker): Promise<boolean> {
  if (!(await rolesOf(db, who.personId)).includes(who.role)) return false; // the role must still be active, not just claimed
  if (who.role === "student") return claim.studentPersonId === who.personId;
  if (who.role === "sponsor") return true;
  const r = await db.query("SELECT 1 FROM claims c JOIN approvers a ON a.person_id = c.assigned_approver_id WHERE c.id = $1 AND c.assigned_approver_id = $2 AND a.status = 'active'", [claim.id, who.personId]);
  return r.rows.length > 0;
}

/** A claim that is not there, is a draft (nothing sent yet), or is not theirs all look the same to the caller. */
async function usableClaim(db: Db, claimId: string, who: Speaker, o: { lock?: boolean } = {}): Promise<Claim> {
  const claim = await getClaim(db, claimId, o);
  if (!claim || claim.status === "draft" || !(await mayUseThread(db, claim, who))) throw new MessageError("not_found", "Unknown claim", 404);
  return claim;
}

async function store(db: Db, p: { claim: Claim; ticketId: string | null; from: Speaker; body: string }, now: Date, keys: Keys): Promise<string> {
  const dek = await dataKey(db, p.claim.studentPersonId, keys).catch((e: unknown) => {
    // The student's details were erased: what is said about them can no longer be kept, so nothing more is added.
    if (e instanceof KeyDestroyedError) throw new MessageError("erased", "This student's details have been erased, so nothing more can be added.", 409);
    throw e;
  });
  const enc = encryptValue(dek, p.claim.studentPersonId, FIELD, p.body);
  return (await db.query<{ id: string }>(
    "INSERT INTO messages (claim_id, ticket_id, from_person_id, from_role, body_enc, sent_at) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
    [p.claim.id, p.ticketId, p.from.personId, p.from.role, enc, now])).rows[0]!.id;
}

async function readAll(db: Db, claim: Claim, ticketId: string | null, viewer: Speaker, keys: Keys): Promise<Message[]> {
  const rows = (await db.query<{ id: string; from_role: MessageRole; from_person_id: string; body_enc: string; sent_at: Date }>(
    "SELECT id, from_role, from_person_id, body_enc, sent_at FROM messages WHERE claim_id = $1 AND ticket_id IS NOT DISTINCT FROM $2 ORDER BY id", [claim.id, ticketId])).rows;
  let dek: Buffer | null = null;
  try { dek = await dataKey(db, claim.studentPersonId, keys); } catch (e) { if (!(e instanceof KeyDestroyedError)) throw e; }
  return rows.map((r) => ({ id: r.id, fromRole: r.from_role, mine: r.from_person_id === viewer.personId, body: dek ? decryptValue(dek, claim.studentPersonId, FIELD, r.body_enc) : null, sentAt: r.sent_at }));
}

/** Staff reading a student's conversation is itself recorded (the student reading their own is not). */
const logRead = (db: Db, viewer: Speaker, claim: Claim, ctx: RequestCtx, keys: Keys) =>
  viewer.role === "student" ? Promise.resolve() : logView(db, { actorPersonId: viewer.personId, actorRole: viewer.role, entityType: "student", entityId: claim.studentPersonId, subjectPersonId: claim.studentPersonId, requestId: ctx.requestId ?? undefined, ip: ctx.ip ?? undefined, device: ctx.device ?? undefined }, keys);

// ---------- the claim's thread ----------

export async function threadFor(pool: Pool, p: { claimId: string; viewer: Speaker }, ctx: RequestCtx = {}, keys: Keys = getKeys()): Promise<Message[]> {
  return withTransaction(pool, async (db) => {
    const claim = await usableClaim(db, p.claimId, p.viewer);
    await logRead(db, p.viewer, claim, ctx, keys);
    return readAll(db, claim, null, p.viewer, keys);
  });
}

/** Writes in the claim's own thread. The other side is told that a message is waiting (the student, or the claim's approver). */
export async function postToThread(pool: Pool, p: { claimId: string; from: Speaker; body: unknown }, now = new Date(), keys: Keys = getKeys()): Promise<{ id: string }> {
  const body = clean(p.body);
  return withTransaction(pool, async (db) => {
    const claim = await usableClaim(db, p.claimId, p.from, { lock: true });
    const id = await store(db, { claim, ticketId: null, from: p.from, body }, now, keys);
    // Everyone in the conversation except the writer is told that a message is waiting: the student, and the claim's approver if there is one who is still active.
    const approver = (await db.query<{ a: string }>("SELECT c.assigned_approver_id AS a FROM claims c JOIN approvers x ON x.person_id = c.assigned_approver_id WHERE c.id = $1 AND x.status = 'active'", [claim.id])).rows[0]?.a;
    const to = [claim.studentPersonId, approver].filter((x): x is string => !!x && x !== p.from.personId);
    for (const personId of to) await notify(db, { personId, template: "message.received", vars: { claim: claim.ref }, dedupeKey: `message:${id}:${personId}` }, now);
    return { id };
  });
}

/**
 * The student answers the approver's question: the answer is kept in the claim's conversation and the claim goes back into
 * review. The move itself returns it to the same approver and tells them (afterTransition), checks it again (fraud), and refuses
 * an answer after the deadline. Add any document first: after this, documents can no longer be added.
 */
export async function answerQuestion(pool: Pool, p: { claimId: string; studentPersonId: string; body: unknown }, now = new Date(), keys: Keys = getKeys()): Promise<{ id: string }> {
  const body = clean(p.body);
  return withTransaction(pool, async (db) => {
    const from: Speaker = { personId: p.studentPersonId, role: "student" };
    const claim = await usableClaim(db, p.claimId, from, { lock: true });
    if (claim.status !== "info_requested") throw new MessageError("not_waiting", "This claim is not waiting for an answer from you", 409);
    await transition(db, { claimId: claim.id, to: "awaiting_approver", actor: { kind: "student", personId: p.studentPersonId }, reason: "answered the question", expectFrom: "info_requested" }, now, keys);
    return { id: await store(db, { claim, ticketId: null, from, body }, now, keys) };
  });
}

// ---------- tickets ----------

interface TicketRow { id: string; claim_id: string; ref: string; student_person_id: string; kind: TicketKind; status: TicketStatus; created_at: Date; due_at: Date; first_answered_at: Date | null; closed_at: Date | null }
const TICKET_SELECT = "SELECT t.id, t.claim_id, c.ref, t.student_person_id, t.kind, t.status, t.created_at, t.due_at, t.first_answered_at, t.closed_at FROM tickets t JOIN claims c ON c.id = t.claim_id";
const toTicket = (r: TicketRow): Ticket => ({
  id: r.id, claimId: r.claim_id, claimRef: r.ref, studentPersonId: r.student_person_id, kind: r.kind, status: r.status,
  createdAt: r.created_at, dueAt: r.due_at, firstAnsweredAt: r.first_answered_at, closedAt: r.closed_at,
});

/** A student asks for help on one of their own claims (or reports a payment not received). One open ticket of each kind per claim. */
export async function openTicket(
  pool: Pool, p: { studentPersonId: string; claimId: string; kind: TicketKind; body: unknown; /** For "not received" (#63): the payment it is about. */ paymentId?: string },
  now = new Date(), keys: Keys = getKeys(),
): Promise<{ ticketId: string }> {
  const body = clean(p.body);
  return withTransaction(pool, async (db) => {
    const from: Speaker = { personId: p.studentPersonId, role: "student" };
    const claim = await usableClaim(db, p.claimId, from, { lock: true });
    const open = (await db.query<{ id: string }>("SELECT id FROM tickets WHERE claim_id = $1 AND kind = $2 AND status <> 'closed'", [claim.id, p.kind])).rows[0];
    if (open) throw new MessageError("already_open", "You already have an open request on this claim. Add to it instead.", 409, { ticketId: open.id });
    const days = (await currentRuleSet(db)).values.ticket_response_days;
    const ticketId = (await db.query<{ id: string }>(
      "INSERT INTO tickets (claim_id, student_person_id, kind, created_at, due_at, payment_id) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
      [claim.id, claim.studentPersonId, p.kind, now, deadlineAfterDays(now, days), p.paymentId ?? null])).rows[0]!.id;
    await store(db, { claim, ticketId, from, body }, now, keys);
    await notifyRole(db, "sponsor", { template: p.kind === "not_received" ? "ticket.not_received" : "ticket.opened", vars: { claim: claim.ref, days }, dedupeKey: `ticket:${ticketId}` }, now);
    return { ticketId };
  });
}

/** Who may see a ticket: the student who opened it, and the sponsors. (Approvers do not: it is between the student and the fund.) */
async function usableTicket(db: Db, ticketId: string, who: Speaker, o: { lock?: boolean } = {}): Promise<Ticket> {
  if (!/^[0-9a-f-]{36}$/i.test(ticketId)) throw new MessageError("not_found", "Unknown request", 404);
  const r = (await db.query<TicketRow>(`${TICKET_SELECT} WHERE t.id = $1${o.lock ? " FOR UPDATE OF t" : ""}`, [ticketId])).rows[0];
  const ok = r && (await rolesOf(db, who.personId)).includes(who.role) && (who.role === "sponsor" || (who.role === "student" && r.student_person_id === who.personId));
  if (!r || !ok) throw new MessageError("not_found", "Unknown request", 404);
  return toTicket(r);
}

export async function ticketThread(pool: Pool, p: { ticketId: string; viewer: Speaker }, ctx: RequestCtx = {}, keys: Keys = getKeys()): Promise<{ ticket: Ticket; messages: Message[] }> {
  return withTransaction(pool, async (db) => {
    const ticket = await usableTicket(db, p.ticketId, p.viewer);
    const claim = (await getClaim(db, ticket.claimId))!;
    await logRead(db, p.viewer, claim, ctx, keys);
    return { ticket, messages: await readAll(db, claim, ticket.id, p.viewer, keys) };
  });
}

/** Adds to a ticket. A sponsor's reply marks it answered (and starts counting as on time); a student's reply opens it again. */
export async function replyToTicket(pool: Pool, p: { ticketId: string; from: Speaker; body: unknown }, now = new Date(), keys: Keys = getKeys()): Promise<{ id: string }> {
  const body = clean(p.body);
  return withTransaction(pool, async (db) => {
    const ticket = await usableTicket(db, p.ticketId, p.from, { lock: true });
    if (ticket.status === "closed") throw new MessageError("ticket_closed", "This request is closed. Please open a new one if you still need help.", 409);
    const claim = (await getClaim(db, ticket.claimId))!;
    const id = await store(db, { claim, ticketId: ticket.id, from: p.from, body }, now, keys);
    if (p.from.role === "sponsor") {
      await db.query("UPDATE tickets SET status = 'answered', first_answered_at = COALESCE(first_answered_at, $2) WHERE id = $1", [ticket.id, now]);
      await notify(db, { personId: ticket.studentPersonId, template: "ticket.answered", vars: { claim: ticket.claimRef }, dedupeKey: `ticket-message:${id}` }, now);
    } else {
      await db.query("UPDATE tickets SET status = 'open' WHERE id = $1", [ticket.id]);
      await notifyRole(db, "sponsor", { template: "ticket.student_replied", vars: { claim: ticket.claimRef }, dedupeKey: `ticket-message:${id}` }, now);
    }
    return { id };
  });
}

/** A sponsor closes a ticket for good; the student can open a new one if they still need help. */
export async function closeTicket(pool: Pool, p: { ticketId: string; sponsorPersonId: string }, now = new Date()): Promise<void> {
  await withTransaction(pool, async (db) => {
    const ticket = await usableTicket(db, p.ticketId, { personId: p.sponsorPersonId, role: "sponsor" }, { lock: true });
    if (ticket.status === "closed") throw new MessageError("ticket_closed", "This request is already closed", 409);
    await db.query("UPDATE tickets SET status = 'closed', closed_at = $2, closed_by = $3 WHERE id = $1", [ticket.id, now, p.sponsorPersonId]);
    await notify(db, { personId: ticket.studentPersonId, template: "ticket.closed", vars: { claim: ticket.claimRef }, dedupeKey: `ticket-closed:${ticket.id}` }, now);
  });
}

/** A student's own requests, newest first. */
export async function ticketsOfStudent(db: Db, studentPersonId: string): Promise<Ticket[]> {
  return (await db.query<TicketRow>(`${TICKET_SELECT} WHERE t.student_person_id = $1 ORDER BY t.created_at DESC, t.id`, [studentPersonId])).rows.map(toTicket);
}

/**
 * For sponsors: what still needs answering. Never-answered first, soonest due first; then the ones the student has written back on, then
 * those waiting on the student. Only a ticket that has NEVER been answered can be overdue: the target is about the first answer.
 */
export async function waitingTickets(db: Db, now = new Date()): Promise<(Ticket & { overdue: boolean })[]> {
  return (await db.query<TicketRow>(`${TICKET_SELECT} WHERE t.status <> 'closed' ORDER BY (t.first_answered_at IS NOT NULL), (t.status = 'answered'), t.due_at, t.id`)).rows.map((r) => ({ ...toTicket(r), overdue: r.first_answered_at === null && r.due_at <= now }));
}
