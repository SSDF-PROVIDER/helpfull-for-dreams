import type { Pool } from "pg";
import type { Db } from "./db-types";
import { appendAudit } from "./audit";
import { getKeys } from "./crypto";
import type { Keys } from "./crypto";
import { DomainError } from "./domain-error";
import { latestConsent, recordConsent } from "./notifications";
import { CONFIDENTIAL_ROLES } from "./permissions";
import { versionedText } from "./versioned-text";
import { withTransaction } from "./tx";

/**
 * The confidentiality agreement every approver accepts before they can open a claim (issue #47, plan section 1). The wording is
 * versioned like the claim declaration: what a person accepted is stored with the version and the time, so it can always be shown
 * later, and a new version asks everyone again. Never edit a published version: add a new one and make it current. The
 * sponsors approve the wording (it follows the approver code of conduct in the Fund Rules).
 */
const AGREEMENT = versionedText({
  "2026-1": [
    "I will keep everything I see about students (their names, IDs, bank details, claims and documents) confidential. I will use it only to decide claims for the fund, and I will not share it, copy it, photograph it or keep it after I stop being an approver.",
    "If I know the student on a claim, or have any other reason I could not be fair, I will tell a sponsor and I will not decide that claim.",
    "I will decide on the evidence and the Fund Rules, and not on what I know about the student from outside.",
    "I will not contact students about their claims outside the app, and I will not ask them for money, gifts or favours.",
    "I understand that every time I open a student, a claim or a document it is recorded with my name, and that the sponsors can see this record.",
    "I understand that the sponsors can pause or remove me as an approver at any time.",
  ],
  // Requirements v1.1: reviewers, who advise on the claims a sponsor gives them, accept the same agreement.
  "2026-2": [
    "I will keep everything I see about students (their names, IDs, bank details, claims and documents) confidential. I will use it only to decide or advise on claims for the fund, and I will not share it, copy it, photograph it or keep it after my role ends.",
    "If I know the student on a claim, or have any other reason I could not be fair, I will tell a sponsor and I will not decide or advise on that claim.",
    "I will decide or advise on the evidence and the Fund Rules, and not on what I know about the student from outside.",
    "I will not contact students about their claims outside the app, and I will not ask them for money, gifts or favours.",
    "I understand that every time I open a student, a claim or a document it is recorded with my name, and that the sponsors can see this record.",
    "I understand that the sponsors can pause or remove me at any time.",
  ],
}, "2026-2");

export const CONFIDENTIALITY_AGREEMENTS = AGREEMENT.versions;
export type ConfidentialityVersion = keyof typeof CONFIDENTIALITY_AGREEMENTS;
/** The version an approver must have accepted today. */
export const CURRENT_CONFIDENTIALITY: ConfidentialityVersion = AGREEMENT.current;
export const confidentialityText = AGREEMENT.text;

/** The kind this is stored under in the `consents` table. */
export const CONFIDENTIALITY_KIND = "approver_confidentiality";

export class ConfidentialityError extends DomainError {
  declare code: "not_approver" | "stale_version" | "not_accepted";
  constructor(code: ConfidentialityError["code"], message: string, status = 400) { super(code, message, status); }
}

/** Whether this person has accepted the version in force. A newer version means asking again. */
export async function hasAcceptedConfidentiality(db: Db, personId: string): Promise<boolean> {
  return (await latestConsent(db, personId, CONFIDENTIALITY_KIND))?.version === CURRENT_CONFIDENTIALITY;
}

/** When and which version, for the sponsor's list (null if never accepted). */
export const confidentialityStatus = (db: Db, personId: string) => latestConsent(db, personId, CONFIDENTIALITY_KIND);

/**
 * An approver accepts the agreement in force. Refused for anyone who is not an approver, for ticking a box without agreeing, and for
 * an older version (the wording changed while the page was open, so they must read the new one). Accepting twice stores nothing new.
 */
export async function acceptConfidentiality(
  pool: Pool, p: { personId: string; roles: readonly string[]; version: string; accepted: boolean; ip?: string | null }, now = new Date(), keys: Keys = getKeys(),
): Promise<{ version: ConfidentialityVersion; acceptedAt: Date }> {
  if (!p.roles.some((r) => (CONFIDENTIAL_ROLES as readonly string[]).includes(r))) throw new ConfidentialityError("not_approver", "Only approvers and reviewers accept this agreement", 403);
  if (!p.accepted) throw new ConfidentialityError("not_accepted", "Please read the agreement and tick that you accept it");
  if (p.version !== CURRENT_CONFIDENTIALITY) throw new ConfidentialityError("stale_version", "The agreement has changed. Please read the new one and accept it", 409);
  return withTransaction(pool, async (db) => {
    await db.query("SELECT 1 FROM persons WHERE id = $1 FOR UPDATE", [p.personId]); // two clicks at once take turns, so it is stored once
    const have = await latestConsent(db, p.personId, CONFIDENTIALITY_KIND);
    if (have?.version === CURRENT_CONFIDENTIALITY) return { version: CURRENT_CONFIDENTIALITY, acceptedAt: have.acceptedAt };
    await recordConsent(db, { personId: p.personId, kind: CONFIDENTIALITY_KIND, version: CURRENT_CONFIDENTIALITY, ip: p.ip }, now);
    await appendAudit(db, { actorPersonId: p.personId, actorRole: "approver", action: "approver.agreement_accepted", entityType: "person", entityId: p.personId, reason: `version ${CURRENT_CONFIDENTIALITY}` }, keys);
    return { version: CURRENT_CONFIDENTIALITY, acceptedAt: now };
  });
}
