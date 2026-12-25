import type { Pool } from "pg";
import { appendAudit } from "./audit";
import { getKeys } from "./crypto";
import type { Keys } from "./crypto";
import { getDelivery } from "./delivery";
import { fallbackStart, scanProof, signupYears, validateSignup } from "./fallback";
import type { FallbackInput, FallbackStart } from "./fallback";
import { CardReaderBusy, cardId, checkIdCard } from "./id-card";
import type { CardCheck, CardProblem, TypedDetails } from "./id-card";
import { auditCtx } from "./otp";
import type { Ctx, Deps } from "./otp";
import { allowRate, ipSubject } from "./rate-limit";
import { withTransaction } from "./tx";

export type CardSignupStart = FallbackStart | { status: "card_refused"; problems: CardProblem[] } | { status: "busy" } | { status: "check_year"; typed: number; onCard: number[] };
type ReadCard = (front: Buffer, back: Buffer, typed: TypedDetails) => Promise<CardCheck>;

/**
 * Step 1 of signing up (decision 8e): both sides of the ID card are read. Any card with the college's
 * pattern gets a code; typed details that are not on it are only noted for the sponsor (decision 8g). The back (home address, phone numbers) is checked and never stored.
 * One exception is asked of the student first: a passing year that is not the end of the batch printed on the card ("check_year",
 * nothing kept and no code sent), since the year cannot be changed by the student later and decides how long they can claim. They
 * correct it, or confirm it (`yearConfirmed`), and the sponsor still sees the difference.
 */
export async function cardSignupStart(
  pool: Pool, i: FallbackInput & { back: Buffer; yearConfirmed?: boolean }, ctx: Ctx = {}, now = new Date(), deps: Deps & { readCard?: ReadCard } = { delivery: getDelivery() }, keys: Keys = getKeys(),
): Promise<CardSignupStart> {
  const { back, yearConfirmed, ...input } = i;
  validateSignup(input, await signupYears(pool, now)); // the typed details first: reading a card is slow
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
  if (card.flags.includes("typed_year") && !yearConfirmed && card.batchEnds?.length) return { status: "check_year", typed: input.passingYear, onCard: card.batchEnds };
  // Capitals and digits only, so one student ID cannot open a second account as "23ECE-01".
  return fallbackStart(pool, { ...input, studentId: cardId(input.studentId) }, ctx, now, deps, keys, card);
}
