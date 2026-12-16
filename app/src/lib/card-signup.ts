import type { Pool } from "pg";
import { appendAudit } from "./audit";
import { getKeys } from "./crypto";
import type { Keys } from "./crypto";
import { getDelivery } from "./delivery";
import { fallbackStart, scanProof, validateSignup } from "./fallback";
import type { FallbackInput, FallbackStart } from "./fallback";
import { CardReaderBusy, cardId, checkIdCard } from "./id-card";
import type { CardCheck, CardProblem, TypedDetails } from "./id-card";
import { auditCtx } from "./otp";
import type { Ctx, Deps } from "./otp";
import { allowRate, ipSubject } from "./rate-limit";
import { withTransaction } from "./tx";

export type CardSignupStart = FallbackStart | { status: "card_refused"; problems: CardProblem[] } | { status: "busy" };
type ReadCard = (front: Buffer, back: Buffer, typed: TypedDetails) => Promise<CardCheck>;

/**
 * Step 1 of signing up (decision 8e): both sides of the ID card are read. Any card with the college's
 * pattern gets a code; typed details that are not on it are only noted for the sponsor (decision 8g). The back (home address, phone numbers) is checked and never stored.
 */
export async function cardSignupStart(
  pool: Pool, i: FallbackInput & { back: Buffer }, ctx: Ctx = {}, now = new Date(), deps: Deps & { readCard?: ReadCard } = { delivery: getDelivery() }, keys: Keys = getKeys(),
): Promise<CardSignupStart> {
  const { back, ...input } = i;
  validateSignup(input, now); // the typed details first: reading a card is slow
  if (!(await allowRate(pool, "cardCheckPerIp", ipSubject(ctx), now))) return { status: "rate_limited" };
  for (const file of [input.file, back]) await scanProof(pool, deps, file, ctx, keys); // before anything opens the pictures
  let card: CardCheck;
  try { card = await (deps.readCard ?? checkIdCard)(input.file, back, input); }
  catch (e) { if (e instanceof CardReaderBusy) return { status: "busy" }; throw e; }
  const { problems } = card;
  if (problems.length > 0) {
    await withTransaction(pool, (db) => appendAudit(db, { action: "fallback.card_refused", entityType: "signup", entityId: "unknown", reason: problems.join(", "), ...auditCtx(ctx) }, keys));
    return { status: "card_refused", problems };
  }
  // Capitals and digits only, so one student ID cannot open a second account as "23ECE-01".
  return fallbackStart(pool, { ...input, studentId: cardId(input.studentId) }, ctx, now, deps, keys, card);
}
