import type { Pool } from "pg";
import { appendAudit } from "./audit";
import { getKeys } from "./crypto";
import type { Keys } from "./crypto";
import { getDelivery } from "./delivery";
import { flagStudent } from "./fraud";
import { fallbackStart, scanProof, signupYears, validateSignup } from "./fallback";
import { notifyRole } from "./notifications";
import { findPersonByLookup } from "./personal-data";
import type { FallbackInput, FallbackStart } from "./fallback";
import { CardReaderBusy, cardId, checkIdCard } from "./id-card";
import type { CardCheck, CardProblem, TypedDetails } from "./id-card";
import { auditCtx } from "./otp";
import type { Ctx, Deps } from "./otp";
import { allowRate, ipSubject } from "./rate-limit";
import { withTransaction } from "./tx";

export type CardSignupStart = FallbackStart | { status: "card_refused"; problems: CardProblem[] } | { status: "busy" } | { status: "check_year"; typed: number; onCard: number[] } | { status: "check_id"; onCard: string };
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
  // The student ID is the one in the barcode, never only what was typed, so nobody can open an account with another student's ID.
  // A typed ID that differs is shown to the student to fix (nothing kept, no code sent), like the passing year below.
  const onCard = card.rollNumbers ?? [];
  if (onCard.length > 1) return { status: "card_refused", problems: ["barcode"] };
  const studentId = onCard[0] ?? cardId(input.studentId); // capitals and digits only, so "23ECE-01" is not a second account
  if (studentId !== cardId(input.studentId)) return { status: "check_id", onCard: studentId };
  if (card.flags.includes("typed_year") && !yearConfirmed && card.batchEnds?.length) return { status: "check_year", typed: input.passingYear, onCard: card.batchEnds };
  const started = await fallbackStart(pool, { ...input, studentId }, ctx, now, deps, keys, card);
  if (started.status === "not_available") await secondSignup(pool, studentId, ctx, now, keys);
  return started;
}

/**
 * A card whose student ID already has an account: possible fraud (one of the two is not that student). Nothing is created; the
 * account holder is flagged (a person checks every later claim) and the sponsors and admins are told. Once a day per student at most.
 */
async function secondSignup(pool: Pool, studentId: string, ctx: Ctx, now: Date, keys: Keys): Promise<void> {
  await withTransaction(pool, async (db) => {
    const personId = await findPersonByLookup(db, "student_id", studentId, keys);
    if (!personId) return;
    await appendAudit(db, { action: "signup.second_attempt", entityType: "student", entityId: personId, subjectPersonId: personId, ...auditCtx(ctx) }, keys);
    const flagged = (await db.query("SELECT 1 FROM student_flags WHERE person_id = $1 AND reason = 'second_signup'", [personId])).rows.length > 0;
    if (!flagged) await flagStudent(db, { personId, reason: "second_signup" }, now, keys);
    const dedupeKey = `signup.second_attempt:${personId}:${now.toISOString().slice(0, 10)}`;
    for (const role of ["sponsor", "admin"] as const) await notifyRole(db, role, { template: "signup.second_attempt", dedupeKey }, now);
  });
}
