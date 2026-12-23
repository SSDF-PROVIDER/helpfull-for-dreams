import { z } from "zod";
import type { AuthorizedContext } from "./authz";
import { getPool } from "./db";
import { json, requestCtx } from "./http";
import { MESSAGE_LIMITS, answerQuestion, closeTicket, openTicket, postToThread, replyToTicket, threadFor, ticketThread, ticketsOfStudent, waitingTickets } from "./messaging";
import type { MessageRole } from "./messaging";
import { domainErrorResponse } from "./route-errors";

/**
 * The handlers behind the message and ticket routes (issue #53). Each route file only names who it is for and which permission it needs
 * (so the "every route checks the caller" test still sees it); what happens is written once, here.
 */
type Ctx = { params: Promise<{ id: string }> };
type Handler = (req: Request, ctx: AuthorizedContext, routeCtx: Ctx) => Promise<Response>;

const bodyOf = z.object({ body: z.string() });
const speaker = (ctx: AuthorizedContext, role: MessageRole) => ({ personId: ctx.principal.personId, role });
const guarded = (fn: (req: Request, ctx: AuthorizedContext, id: string, body: string | null) => Promise<Response>, o: { body: boolean }): Handler => async (req, ctx, routeCtx) => {
  try {
    const { id } = await routeCtx.params;
    let text: string | null = null;
    if (o.body) {
      // Refuse an enormous request before reading it all (the characters themselves are limited again when the message is stored).
      if (Number(req.headers.get("content-length") ?? 0) > MESSAGE_LIMITS.requestBytesMax) return json({ error: "message_too_long" }, 413);
      const parsed = bodyOf.safeParse(await req.json().catch(() => null));
      if (!parsed.success) return json({ error: "invalid" }, 400);
      text = parsed.data.body;
    }
    return await fn(req, ctx, id, text);
  } catch (e) {
    return domainErrorResponse(e);
  }
};

/** The claim's own thread: read it, or add to it. */
export const threadGet = (role: MessageRole): Handler => guarded(async (req, ctx, id) =>
  json({ messages: await threadFor(getPool(), { claimId: id, viewer: speaker(ctx, role) }, requestCtx(req)) }), { body: false });
export const threadPost = (role: MessageRole): Handler => guarded(async (_req, ctx, id, body) =>
  json(await postToThread(getPool(), { claimId: id, from: speaker(ctx, role), body })), { body: true });

/** The student answers the approver's question, which sends the claim back into review. */
export const answerPost: Handler = guarded(async (_req, ctx, id, body) =>
  json(await answerQuestion(getPool(), { claimId: id, studentPersonId: ctx.principal.personId, body })), { body: true });

/** A student opens a help request on one of their claims. (Reporting a payment not received is opened by its own button, not here.) */
export const helpPost: Handler = guarded(async (_req, ctx, id, body) =>
  json(await openTicket(getPool(), { studentPersonId: ctx.principal.personId, claimId: id, kind: "help", body })), { body: true });

/** One ticket: read it, or reply to it, as the student who opened it or as a sponsor. */
export const ticketGet = (role: MessageRole): Handler => guarded(async (req, ctx, id) =>
  json(await ticketThread(getPool(), { ticketId: id, viewer: speaker(ctx, role) }, requestCtx(req))), { body: false });
export const ticketReply = (role: MessageRole): Handler => guarded(async (_req, ctx, id, body) =>
  json(await replyToTicket(getPool(), { ticketId: id, from: speaker(ctx, role), body })), { body: true });
export const ticketClose: Handler = guarded(async (_req, ctx, id) => { await closeTicket(getPool(), { ticketId: id, sponsorPersonId: ctx.principal.personId }); return json({ ok: true }); }, { body: false });

/** Lists: a student's own requests; what the sponsors still have to answer. */
export const myTickets = async (_req: Request, ctx: AuthorizedContext): Promise<Response> => json({ tickets: await ticketsOfStudent(getPool(), ctx.principal.personId) });
export const waitingForSponsors = async (): Promise<Response> => json({ tickets: await waitingTickets(getPool()) });
