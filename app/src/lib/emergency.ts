import type { Pool } from "pg";
import type { Db } from "./db-types";
import { appendAudit } from "./audit";
import { CLAIM_FORM } from "./claim-form-limits";
import type { ClaimStatus } from "./claim-status";
import type { Claim } from "./claims";
import { ClaimError, getClaim } from "./claims";
import { getKeys } from "./crypto";
import type { Keys } from "./crypto";
import { DomainError } from "./domain-error";
import type { EmergencyKind } from "./domain";
import { documentsFor, uploadDocument } from "./documents";
import type { Uploaded } from "./documents";
import type { RequestCtx } from "./request-context";
import { notify, notifyRole } from "./notifications";
import { ruleSetVersion } from "./settings";
import { deadlineAfterDays, lastDayBefore } from "./time";
import { withTransaction } from "./tx";
import type { Scanner } from "./virus-scan";

/**
 * Emergency claims (issue #41, plan sections 3 and 5). An emergency is never auto-approved and never blocked by bills (routing.ts
 * and claim-checks.ts). This file is the rest: the student says which KIND of emergency it is, may submit without the proof,
 * and has a few days afterwards (7 by default, a rule) to send it from the claim page. A job notes it once for the sponsors when
 * the time passes with nothing. The plan sets no other consequence, so there is none here: a person decides what follows.
 */
export class EmergencyError extends DomainError {
  declare code: "not_emergency" | "window_closed" | "claim_closed";
  constructor(code: EmergencyError["code"], message: string, status = 400) { super(code, message, status); }
}

/** Statuses in which there is nothing left to prove: the claim is not open (or was never sent). One list for the upload, the overdue job and the page. */
export const NO_PROOF_STATUSES: readonly ClaimStatus[] = ["draft", "cancelled", "rejected", "expired", "settled", "returned", "adjusted", "written_off"];
/** What counts as proof of an emergency: a bill, or another proof document. */
const PROOF_KINDS = ["bill", "claim_proof"];
/** SQL: the claim has a proof whose latest version has not been found infected (one waiting in quarantine counts). */
const HAS_USABLE_PROOF = `EXISTS (SELECT 1 FROM documents d JOIN LATERAL (SELECT v.scan_status FROM document_versions v WHERE v.document_id = d.id ORDER BY v.version DESC LIMIT 1) lv ON true
  WHERE d.subject_type = 'claim' AND d.subject_id = e.claim_id::text AND d.kind = ANY($PK) AND lv.scan_status <> 'infected')`;

export interface EmergencyInfo {
  kind: EmergencyKind | null; proofDueAt: Date; proofReceivedAt: Date | null; overdueNotedAt: Date | null;
  /** There is a proof that was not found infected (the first upload may have been blocked afterwards). */
  hasProof: boolean;
  /** The time to send proof has not run out. */
  windowOpen: boolean;
  /** The student still has to send proof, and may. */
  awaitingProof: boolean;
}

/** The proof side of an emergency claim, or null when it is not an emergency claim. */
export async function emergencyInfo(db: Db, claimId: string, now = new Date()): Promise<EmergencyInfo | null> {
  const r = (await db.query<{ proof_due_at: Date; proof_received_at: Date | null; overdue_noted_at: Date | null; emergency_kind: EmergencyKind | null; has_proof: boolean }>(
    `SELECT e.proof_due_at, e.proof_received_at, e.overdue_noted_at, d.emergency_kind, ${HAS_USABLE_PROOF.replace("$PK", "$2")} AS has_proof
       FROM emergency_claims e JOIN claim_details d ON d.claim_id = e.claim_id WHERE e.claim_id = $1`, [claimId, PROOF_KINDS])).rows[0];
  if (!r) return null;
  const windowOpen = r.proof_due_at > now;
  return { kind: r.emergency_kind, proofDueAt: r.proof_due_at, proofReceivedAt: r.proof_received_at, overdueNotedAt: r.overdue_noted_at, hasProof: r.has_proof, windowOpen, awaitingProof: !r.has_proof && windowOpen };
}

/**
 * Called when an emergency claim has just been submitted, in the same transaction: starts the proof window from the rules the claim
 * was submitted under. If proof was attached with the claim it counts as received at once; otherwise the student is told by when to send it.
 */
export async function openEmergency(db: Db, claim: Claim, now = new Date()): Promise<void> {
  const rules = (await ruleSetVersion(db, claim.ruleVersion))!.values;
  const due = deadlineAfterDays(now, rules.emergency_proof_days);
  const withProof = (await documentsFor(db, "claim", claim.id)).some((d) => d.scanStatus !== "infected" && PROOF_KINDS.includes(d.kind));
  await db.query("INSERT INTO emergency_claims (claim_id, proof_due_at, proof_received_at) VALUES ($1,$2,$3)", [claim.id, due, withProof ? now : null]);
  if (!withProof) await notify(db, { personId: claim.studentPersonId, template: "emergency.proof_due", vars: { claim: claim.ref, date: lastDayBefore(due) }, dedupeKey: `emergency-proof-due:${claim.id}` }, now);
}

/**
 * The student sends proof for their own emergency claim, after submitting and while the time lasts. It is an ordinary document
 * (checked, virus-scanned, versioned) of kind "claim_proof". The first one records when proof arrived. Refused for a claim that is not an
 * emergency, one that is cancelled, rejected or finished, and after the time has run out.
 */
export async function attachEmergencyProof(
  pool: Pool, p: { studentPersonId: string; claimId: string; file: Buffer }, ctx: RequestCtx = {}, now = new Date(), deps: { scanner?: Scanner } = {}, keys: Keys = getKeys(),
): Promise<Uploaded> {
  // Checked inside the upload's own transaction, holding the claim's row lock, so it cannot slip in beside a decision on the claim.
  const guard = async (db: Db) => {
    const claim = await getClaim(db, p.claimId, { lock: true });
    if (!claim || claim.studentPersonId !== p.studentPersonId) throw new ClaimError("not_found", "Unknown claim");
    const e = (await db.query<{ proof_due_at: Date }>("SELECT proof_due_at FROM emergency_claims WHERE claim_id = $1", [claim.id])).rows[0];
    if (!e) throw new EmergencyError("not_emergency", "This is not an emergency claim");
    if (NO_PROOF_STATUSES.includes(claim.status)) throw new EmergencyError("claim_closed", "This claim is no longer open, so proof cannot be added", 409);
    if (e.proof_due_at <= now) throw new EmergencyError("window_closed", "The time to send proof has passed. Please contact the fund.", 409);
    if ((await documentsFor(db, "claim", claim.id)).length >= CLAIM_FORM.maxDocuments) throw new ClaimError("incomplete", `At most ${CLAIM_FORM.maxDocuments} documents can be attached to one claim`);
    await db.query("UPDATE emergency_claims SET proof_received_at = COALESCE(proof_received_at, $2) WHERE claim_id = $1", [claim.id, now]); // rolls back with the upload if it fails
  };
  return uploadDocument(pool, { ownerPersonId: p.studentPersonId, uploadedBy: p.studentPersonId, kind: "claim_proof", subjectType: "claim", subjectId: p.claimId, file: p.file, guard }, ctx, now, deps, keys);
}

/**
 * For the daily job: an emergency claim whose time to send proof has passed with nothing received is noted ONCE (a note on the claim's
 * history, the audit log, and a message to the sponsors). Claims that were cancelled, rejected or finished are left alone. Safe to run twice.
 * A claim whose note fails is counted in `failed` (so the job's run shows it) and is tried again on the next run.
 */
export interface OverdueProofReport { noted: number; failed: number }
export async function noteOverdueProofs(pool: Pool, now = new Date(), keys: Keys = getKeys()): Promise<OverdueProofReport> {
  const { rows } = await pool.query<{ claim_id: string }>(
    `SELECT e.claim_id FROM emergency_claims e JOIN claims c ON c.id = e.claim_id
      WHERE e.overdue_noted_at IS NULL AND e.proof_due_at <= $1 AND NOT (c.status = ANY($2)) AND NOT ${HAS_USABLE_PROOF.replace("$PK", "$3")}
      ORDER BY e.proof_due_at LIMIT 500`, [now, NO_PROOF_STATUSES, PROOF_KINDS]);
  const report: OverdueProofReport = { noted: 0, failed: 0 };
  for (const r of rows) {
    report.noted += await withTransaction(pool, async (db) => {
      const claim = await getClaim(db, r.claim_id, { lock: true });
      if (!claim || NO_PROOF_STATUSES.includes(claim.status)) return 0; // cancelled or decided since it was selected
      // Under the lock again: proof may have arrived, or another run may have noted it.
      const again = await db.query("SELECT 1 FROM emergency_claims e WHERE e.claim_id = $1 AND e.overdue_noted_at IS NULL AND NOT "+HAS_USABLE_PROOF.replace("$PK", "$2"), [r.claim_id, PROOF_KINDS]);
      if (!again.rowCount) return 0;
      await db.query("UPDATE emergency_claims SET overdue_noted_at = $2 WHERE claim_id = $1", [r.claim_id, now]);
      await db.query("INSERT INTO claim_events (claim_id, kind, actor_role, reason, occurred_at) VALUES ($1, 'emergency_proof_overdue', 'system', 'the time to send proof passed and no usable proof arrived', $2)", [claim.id, now]);
      await appendAudit(db, { actorRole: "system", action: "claim.emergency_proof_overdue", entityType: "claim", entityId: claim.id }, keys);
      await notifyRole(db, "sponsor", { template: "emergency.proof_overdue", vars: { claim: claim.ref }, dedupeKey: `emergency-proof-overdue:${claim.id}` }, now);
      return 1;
    }).catch((e: unknown) => {
      console.error(`emergency proof check failed for ${r.claim_id}:`, e instanceof Error ? e.message : e);
      report.failed++;
      return 0;
    });
  }
  return report;
}
