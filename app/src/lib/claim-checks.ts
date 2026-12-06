import type { Db } from "./db-types";
import type { ClaimType } from "./domain";
import { studentClaimState } from "./lifecycle";
import { currentRuleSet } from "./settings";
import { ADVISORY_LOCKS } from "./locks";

/**
 * The checks run live when the form is opened and again inside the submit transaction (issue #36, plan section 4):
 * the student must be allowed to claim, no advance bill may be overdue, an unbilled advance blocks another advance, and
 * an unfinished course blocks another course. An EMERGENCY is never blocked by bills. (A bill mismatch and unverified bank
 * details are blocks too, but the bill verification and the bank-details screens they depend on are not built yet.)
 * The bill block is checked against the deadline itself, so it holds from the first second of day 15 (#71).
 */
export interface ClaimBlock {
  code: "not_eligible" | "bill_overdue" | "proof_overdue" | "unbilled_advance" | "unfinished_course";
  message: string;
  /** What the student can do about it, shown as a button. */
  action?: { label: string; href: string };
}

/** An advance has a bill still to be verified, unless it is in one of these statuses. */
export const ADVANCE_BILL_DONE = ["draft", "rejected", "cancelled", "expired", "returned", "written_off", "adjusted", "bill_verified", "settled"] as const;
/** A course is unfinished until it is settled or ends without one (a draft does not count). */
export const COURSE_ENDED = ["draft", "rejected", "cancelled", "expired", "returned", "written_off", "adjusted", "settled"] as const;

interface Ref { id: string; ref: string }
export interface BlockFacts {
  eligible: { ok: boolean; reason?: string };
  overdueBill: Ref | null;
  /** A course whose completion proof is overdue (#74). */
  overdueProof: Ref | null;
  unbilledAdvances: Ref[];
  /** Courses not finished yet, oldest first. */
  unfinishedCourses: Ref[];
  maxUnbilledAdvances: number;
  maxUnfinishedCourses: number;
}

/** What is true about the student right now, read once (the home page then checks every category against it). */
export async function blockFacts(db: Db, studentPersonId: string, now = new Date()): Promise<BlockFacts> {
  const state = await studentClaimState(db, studentPersonId, now);
  const rules = (await currentRuleSet(db)).values;
  const refs = async (sql: string, params: unknown[]) => (await db.query<Ref>(sql, [studentPersonId, ...params])).rows;
  const [overdue, proof, advances, course] = await Promise.all([
    // Overdue now, even if the bill-clock job has not moved the claim yet (#71); a paused clock is not overdue.
    refs(`SELECT id, ref FROM claims WHERE student_person_id = $1
            AND ((status = 'bill_overdue' AND (bill_due_at IS NULL OR bill_due_at <= $2)) -- an extension (#72) lifts it until its date
              OR (status = 'paid' AND claim_type = 'advance' AND bill_due_at <= $2 AND bill_clock_paused_at IS NULL))
          ORDER BY submitted_at LIMIT 1`, [now]),
    // Overdue now, even if the proof-clock job has not moved the claim yet (#74).
    refs(`SELECT id, ref FROM claims WHERE student_person_id = $1
            AND (status = 'proof_overdue' OR (status = 'awaiting_completion_proof' AND proof_due_at <= $2))
          ORDER BY submitted_at LIMIT 1`, [now]),
    refs("SELECT id, ref FROM claims WHERE student_person_id = $1 AND claim_type = 'advance' AND status <> ALL($2) ORDER BY created_at", [ADVANCE_BILL_DONE]),
    refs("SELECT id, ref FROM claims WHERE student_person_id = $1 AND claim_type = 'staged' AND status <> ALL($2) ORDER BY created_at", [COURSE_ENDED]),
  ]);
  return {
    eligible: { ok: state.eligible, reason: state.eligible ? undefined : state.reason },
    overdueBill: overdue[0] ?? null, overdueProof: proof[0] ?? null, unbilledAdvances: advances, unfinishedCourses: course,
    maxUnbilledAdvances: rules.unbilled_advances_per_student, maxUnfinishedCourses: rules.course_unfinished_per_student,
  };
}

/** What blocks a claim of this kind in this category (empty means allowed). Pure: the same facts answer for every category. */
export function blocksFor(f: BlockFacts, o: { claimType?: ClaimType; emergency?: boolean } = {}): ClaimBlock[] {
  const out: ClaimBlock[] = [];
  if (!f.eligible.ok) out.push({ code: "not_eligible", message: f.eligible.reason ?? "You cannot make a claim now." });
  if (o.emergency) return out; // never blocked by bills
  if (f.overdueBill) out.push({ code: "bill_overdue", message: `Upload the bill for ${f.overdueBill.ref} to make new requests.`, action: { label: "Upload the bill", href: `/student/claims/${f.overdueBill.id}` } });
  if (f.overdueProof) out.push({ code: "proof_overdue", message: `The completion proof for ${f.overdueProof.ref} is overdue, so new requests are blocked. Please contact the fund.`, action: { label: "Open that claim", href: `/student/claims/${f.overdueProof.id}` } });
  if (o.claimType === "advance" && f.unbilledAdvances.length >= f.maxUnbilledAdvances) {
    const first = f.unbilledAdvances[0]!;
    out.push({ code: "unbilled_advance", message: `You already have an advance (${first.ref}) whose bill is not verified yet. A new advance can start after that.`, action: { label: "Open that claim", href: `/student/claims/${first.id}` } });
  }
  if (o.claimType === "staged" && f.unfinishedCourses.length >= f.maxUnfinishedCourses) {
    const first = f.unfinishedCourses[0]; // none when the rules allow no unfinished course at all
    out.push({
      code: "unfinished_course", message: first ? `You already have a course (${first.ref}) that is not finished. A new course can start after that.` : "A new course cannot be started now.",
      ...(first ? { action: { label: "Open that claim", href: `/student/claims/${first.id}` } } : {}),
    });
  }
  return out;
}

export const claimBlocks = async (db: Db, studentPersonId: string, o: { claimType?: ClaimType; emergency?: boolean } = {}, now = new Date()): Promise<ClaimBlock[]> =>
  blocksFor(await blockFacts(db, studentPersonId, now), o);

/**
 * Takes this student's submit lock for the rest of the transaction. Two tabs or phones submitting at once take it in turn,
 * so the second one sees the first one's claim when it checks the limits. Other students are not held up.
 */
export async function lockStudentClaims(db: Db, studentPersonId: string): Promise<void> {
  await db.query("SELECT pg_advisory_xact_lock($1, hashtext($2))", [ADVISORY_LOCKS.studentClaims, studentPersonId]);
}
