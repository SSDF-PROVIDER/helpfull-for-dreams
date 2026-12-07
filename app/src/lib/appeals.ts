import type { Pool } from "pg";
import { isCourseClaim } from "./domain";
import { appendAudit } from "./audit";
import { getCategoryVersion } from "./categories";
import { getClaim, transition } from "./claims";
import type { Claim } from "./claims";
import { getKeys } from "./crypto";
import type { Keys } from "./crypto";
import type { Db } from "./db-types";
import { DomainError } from "./domain-error";
import { ruleSetVersion } from "./settings";
import { deadlineAfterDays } from "./time";
import { withTransaction } from "./tx";

/**
 * Appeals (issue #51, plan v0 section 5). A student may appeal a rejection ONCE, within `appeal_window_days` [7] of it
 * (the claim's rule version), saying why. The appeal is decided by someone who made no earlier decision on the claim:
 * the assignment engine (#48) gives it round-robin to such an approver, or, when none can take it, a sponsor who made
 * no earlier decision decides it (#50's rules: a sponsor's approval still needs a second person). Its decision is final:
 * a claim rejected again cannot be appealed again. Course claims are the sponsors' (#54) and are not appealed here.
 */
export class AppealError extends DomainError {
  declare code: "not_found" | "not_rejected" | "already_appealed" | "window_closed" | "invalid";
  constructor(code: AppealError["code"], message: string) {
    super(code, message, { not_found: 404, not_rejected: 409, already_appealed: 409, window_closed: 409, invalid: 400 }[code]);
  }
}

/** Everyone who made a decision on this claim (approved, rejected, asked, sent for a second approval...): none of them decides its appeal. */
export async function priorDeciders(db: Db, claimId: string): Promise<string[]> {
  return (await db.query<{ p: string }>(
    "SELECT DISTINCT actor_person_id AS p FROM claim_events WHERE claim_id = $1 AND kind = 'status' AND actor_role IN ('approver', 'sponsor') AND actor_person_id IS NOT NULL", [claimId],
  )).rows.map((r) => r.p);
}

export const wasAppealed = async (db: Db, claimId: string): Promise<boolean> =>
  (await db.query("SELECT 1 FROM claim_events WHERE claim_id = $1 AND kind = 'status' AND to_status = 'appealed' LIMIT 1", [claimId])).rows.length > 0;

export type AppealState = { canAppeal: true; until: Date } | { canAppeal: false; why: "not_rejected" | "already_appealed" | "window_closed"; until: Date | null };

/** Whether the student may appeal now, and until when. */
export async function appealState(db: Db, c: Claim, now: Date): Promise<AppealState> {
  if (c.status !== "rejected") return { canAppeal: false, why: "not_rejected", until: null };
  if (await wasAppealed(db, c.id)) return { canAppeal: false, why: "already_appealed", until: null };
  const days = (await ruleSetVersion(db, c.ruleVersion))!.values.appeal_window_days;
  const until = deadlineAfterDays(c.statusChangedAt, days);
  return now < until ? { canAppeal: true, until } : { canAppeal: false, why: "window_closed", until };
}

/** The student appeals their rejected claim, saying why. It goes to someone who made no earlier decision on it. */
export async function appealClaim(pool: Pool, p: { claimId: string; studentPersonId: string; reason: string }, now = new Date(), keys: Keys = getKeys()): Promise<Claim> {
  const reason = (p.reason ?? "").trim();
  if (reason.length < 3 || reason.length > 1000) throw new AppealError("invalid", "Say why you appeal (3 to 1000 characters)");
  return withTransaction(pool, async (db) => {
    const c = await getClaim(db, p.claimId, { lock: true });
    if (!c || c.studentPersonId !== p.studentPersonId) throw new AppealError("not_found", "Unknown claim"); // never reveal another student's claim
    const category = (await getCategoryVersion(db, c.categoryVersionId))!;
    if (isCourseClaim(c, category)) throw new AppealError("not_rejected", "A course claim is reviewed by the sponsors; ask for help from the claim page");
    const state = await appealState(db, c, now);
    if (!state.canAppeal) {
      throw new AppealError(state.why, state.why === "already_appealed" ? "This claim was already appealed; the decision on the appeal is final"
        : state.why === "window_closed" ? "The time to appeal this rejection has passed" : "Only a rejected claim can be appealed");
    }
    const r = await transition(db, { claimId: c.id, to: "appealed", actor: { kind: "student", personId: p.studentPersonId }, reason, expectFrom: "rejected" }, now, keys);
    await appendAudit(db, { actorPersonId: p.studentPersonId, actorRole: "student", action: "claim.appealed", entityType: "claim", entityId: c.id, subjectPersonId: p.studentPersonId, reason }, keys);
    // To an approver who made no earlier decision, at once if one is free; otherwise the assignment job tells the sponsors.
    await (await import("./assignment")).assignClaim(db, c.id, now, keys, { noFallback: true });
    return r.claim;
  });
}
