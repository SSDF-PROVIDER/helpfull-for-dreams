import type { Db } from "./db-types";
import { appendAudit } from "./audit";
import type { Claim } from "./claims";
import { ClaimError, getClaim, transition } from "./claims";
import { getKeys } from "./crypto";
import type { Keys } from "./crypto";
import type { FlagKind, StudentFlagReason } from "./domain";
import { ADVISORY_LOCKS } from "./locks";

/**
 * Fraud checks (issue #38, plan section 5). Right after a claim is submitted it is compared with the other claims:
 *   - the same FILE (its SHA-256 fingerprint) on another claim,
 *   - the same bill number + seller + amount on another claim, whatever the capitals, spaces or punctuation,
 *   - a student flagged after a write-off or a failed post-check.
 * A hit moves the claim to FLAGGED and records what it matched, for the approver. The student is told only that the claim is
 * being checked: the other claim may be someone else's. Rejected, cancelled and expired claims, and drafts, never count.
 */

/** Claims in these statuses are not "active": a bill or file used only on one of them can be used again. */
export const INACTIVE_STATUSES = ["draft", "rejected", "cancelled", "expired"] as const;

/**
 * The value 0 to 9 of a decimal digit in any script (Devanagari, Tamil, Arabic-Indic...): each script's digits are a run of ten
 * in a row, so it is the distance from the start of that run.
 */
function digitValue(ch: string): number {
  let start = ch.codePointAt(0)!;
  while (/^\p{Nd}$/u.test(String.fromCodePoint(start - 1))) start--;
  return (ch.codePointAt(0)! - start) % 10;
}

/**
 * Text as it is compared: capitals, spaces and punctuation do not matter; letters and digits in any script do, and a digit is the
 * same digit whichever script it is written in ("INV-123" and "INV-१२३" are one bill). A capital dotted I leaves no stray dot behind.
 */
export const normalizeBillText = (s: string): string =>
  s.normalize("NFKC").toLowerCase().replace(/\u0307/g, "").replace(/\p{Nd}/gu, (d) => String(digitValue(d))).replace(/[^\p{L}\p{M}\p{N}]/gu, "");

/** One text for "this bill": number, seller and amount, or null when any of the three is missing (then there is nothing to match). */
export function billKey(d: { billNumber: string; vendor: string; amountPaise: number | null }): string | null {
  const number = normalizeBillText(d.billNumber), seller = normalizeBillText(d.vendor);
  return number && seller && d.amountPaise ? `${number}|${seller}|${d.amountPaise}` : null; // "|" is never left in the parts
}

export interface FraudHit { kind: FlagKind; matchedClaimId: string | null; matchedRef: string | null; detail: string }

/**
 * Takes a lock for each file and bill in this claim, for the rest of the transaction. Two claims that carry the same file or bill,
 * submitted at the same moment, take turns, so the second one sees the first as submitted and is flagged. (Always taken in
 * the same order, so two claims with several things in common cannot wait on each other.)
 */
export async function lockFraudKeys(db: Db, keys: (string | null)[]): Promise<void> {
  for (const key of [...new Set(keys.filter((k): k is string => k !== null))].sort()) {
    await db.query("SELECT pg_advisory_xact_lock($1, hashtext($2))", [ADVISORY_LOCKS.fraudKeys, key]);
  }
}

/**
 * The fingerprints of the files a claim carries now: the newest version of each document that was not found infected. This is the
 * same rule the comparison below applies to the OTHER claim, so both sides always look at the same version of a document.
 */
export async function claimFileHashes(db: Db, claimId: string): Promise<string[]> {
  const { rows } = await db.query<{ sha256: string }>(
    `SELECT DISTINCT ON (v.document_id) v.sha256 FROM document_versions v JOIN documents d ON d.id = v.document_id
      WHERE d.subject_type = 'claim' AND d.subject_id = $1 AND v.scan_status <> 'infected' ORDER BY v.document_id, v.version DESC`, [claimId]);
  return [...new Set(rows.map((r) => r.sha256))];
}

/** What the claim matches. Looks at the claim's stored bill key and the files attached to it now. */
export async function findHits(db: Db, claim: Pick<Claim, "id" | "studentPersonId">): Promise<FraudHit[]> {
  const hits: FraudHit[] = [];
  const seen = new Set<string>(); // one flag per other claim and kind
  const add = (hit: FraudHit) => { const id = `${hit.kind}:${hit.matchedClaimId}`; if (!seen.has(id)) { seen.add(id); hits.push(hit); } };

  const hashes = await claimFileHashes(db, claim.id);
  if (hashes.length > 0) {
    // Only each document's latest version counts on the other claim too: a file that was replaced was never the one relied on.
    const { rows } = await db.query<{ id: string; ref: string; sha256: string }>(
      `SELECT DISTINCT ON (c.id) c.id, c.ref, v.sha256
         FROM document_versions v JOIN documents d ON d.id = v.document_id AND d.subject_type = 'claim' JOIN claims c ON c.id::text = d.subject_id
        WHERE v.sha256 = ANY($1) AND v.scan_status <> 'infected' AND c.id <> $2 AND c.submitted_at IS NOT NULL AND c.status <> ALL($3)
          AND v.version = (SELECT max(v2.version) FROM document_versions v2 WHERE v2.document_id = v.document_id AND v2.scan_status <> 'infected')
        ORDER BY c.id, c.submitted_at`, [hashes, claim.id, INACTIVE_STATUSES]);
    for (const r of rows) add({ kind: "same_file", matchedClaimId: r.id, matchedRef: r.ref, detail: `The same file (ending ${r.sha256.slice(-8)}) is on ${r.ref}` });
  }

  const key = (await db.query<{ bill_key: string | null }>("SELECT bill_key FROM claim_details WHERE claim_id = $1", [claim.id])).rows[0]?.bill_key ?? null;
  if (key) {
    const { rows } = await db.query<{ id: string; ref: string }>(
      `SELECT c.id, c.ref FROM claim_details d JOIN claims c ON c.id = d.claim_id
        WHERE d.bill_key = $1 AND c.id <> $2 AND c.submitted_at IS NOT NULL AND c.status <> ALL($3) ORDER BY c.submitted_at`, [key, claim.id, INACTIVE_STATUSES]);
    for (const r of rows) add({ kind: "same_bill", matchedClaimId: r.id, matchedRef: r.ref, detail: `The same bill number, seller and amount are on ${r.ref}` });
  }

  const flag = (await db.query<{ reason: StudentFlagReason }>("SELECT reason FROM student_flags WHERE person_id = $1 ORDER BY id DESC LIMIT 1", [claim.studentPersonId])).rows[0];
  if (flag) add({ kind: "student_flagged", matchedClaimId: null, matchedRef: null, detail: `The student is flagged after ${FLAG_REASON_TEXT[flag.reason]}: every claim needs manual approval` });
  return hits;
}

/**
 * Runs the checks on a SUBMITTED claim. A hit records what it matched (for the approver) and moves the claim to FLAGGED, in
 * the caller's transaction. The timeline note is neutral: the student must not learn about another claim from it.
 */
export async function checkAndFlag(db: Db, claimId: string, now = new Date(), keys: Keys = getKeys()): Promise<{ hits: FraudHit[]; claim: Claim }> {
  const claim = await getClaim(db, claimId, { lock: true });
  if (!claim) throw new ClaimError("not_found", "Unknown claim");
  if (claim.status !== "submitted") throw new ClaimError("illegal_move", "Only a submitted claim goes through the fraud checks");
  const hits = await findHits(db, claim);
  if (hits.length === 0) return { hits, claim };
  for (const h of hits) await db.query("INSERT INTO claim_flags (claim_id, kind, matched_claim_id, detail, created_at) VALUES ($1,$2,$3,$4,$5)", [claimId, h.kind, h.matchedClaimId, h.detail, now]);
  const moved = await transition(db, { claimId, to: "flagged", actor: { kind: "system" }, reason: "automatic checks" }, now, keys);
  return { hits, claim: moved.claim };
}

/**
 * A claim coming back into review is checked again, and whatever it matches is recorded on it for the approver: an APPEALED claim
 * (a rejected claim does not count in the checks, so its bill may have been used again meanwhile), and one ANSWERED after a question
 * (a document may have come with the answer). It does not move to FLAGGED: the flags are what the approver sees. Matches already
 * recorded are not repeated.
 */
export async function recordHitsForReview(db: Db, claimId: string, now = new Date()): Promise<FraudHit[]> {
  const claim = await getClaim(db, claimId);
  if (!claim) throw new ClaimError("not_found", "Unknown claim");
  const hits = await findHits(db, claim);
  const have = new Set((await db.query<{ kind: string; matched_claim_id: string | null }>("SELECT kind, matched_claim_id FROM claim_flags WHERE claim_id = $1", [claimId])).rows.map((r) => `${r.kind}:${r.matched_claim_id}`));
  for (const h of hits) {
    if (have.has(`${h.kind}:${h.matchedClaimId}`)) continue;
    await db.query("INSERT INTO claim_flags (claim_id, kind, matched_claim_id, detail, created_at) VALUES ($1,$2,$3,$4,$5)", [claimId, h.kind, h.matchedClaimId, h.detail, now]);
  }
  return hits;
}

/** What flagged a claim, for the approver and the sponsor (never for the student): the reason and the claim it matched. */
export interface ClaimFlag { kind: FlagKind; detail: string; matchedClaimId: string | null; matchedRef: string | null; createdAt: Date }
export async function claimFlags(db: Db, claimId: string): Promise<ClaimFlag[]> {
  const { rows } = await db.query<{ kind: FlagKind; detail: string; matched_claim_id: string | null; ref: string | null; created_at: Date }>(
    "SELECT f.kind, f.detail, f.matched_claim_id, m.ref, f.created_at FROM claim_flags f LEFT JOIN claims m ON m.id = f.matched_claim_id WHERE f.claim_id = $1 ORDER BY f.id", [claimId]);
  return rows.map((r) => ({ kind: r.kind, detail: r.detail, matchedClaimId: r.matched_claim_id, matchedRef: r.ref, createdAt: r.created_at }));
}

/**
 * Flags a student: from now on every claim they submit is flagged for manual approval. Called when a write-off is recorded or a
 * post-check fails (those issues call this; it exists here so the check and the flag live together).
 */
const FLAG_REASON_TEXT: Record<StudentFlagReason, string> = { write_off: "a write-off", failed_post_check: "a failed post-check", second_signup: "someone else tried to sign up with their student ID" };

export async function flagStudent(db: Db, p: { personId: string; reason: StudentFlagReason; claimId?: string }, now = new Date(), keys: Keys = getKeys()): Promise<void> {
  await db.query("INSERT INTO student_flags (person_id, reason, claim_id, created_at) VALUES ($1,$2,$3,$4)", [p.personId, p.reason, p.claimId ?? null, now]);
  await appendAudit(db, { action: "student.flagged", entityType: "student", entityId: p.personId, subjectPersonId: p.personId, reason: p.reason }, keys);
}

export const isStudentFlagged = async (db: Db, personId: string): Promise<boolean> => (await db.query("SELECT 1 FROM student_flags WHERE person_id = $1 LIMIT 1", [personId])).rows.length > 0;
