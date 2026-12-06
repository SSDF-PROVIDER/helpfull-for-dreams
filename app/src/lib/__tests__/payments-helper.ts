import type { Pool } from "pg";
import { expect } from "vitest";
import { checkBankDetails, submitBankDetails } from "../bank";
import { fundApprovedClaim } from "../funds";
import { currentPause, requestResume } from "../payment-safety";
import { approvePending } from "../staff-admin";
import { sourceBalances } from "../ledger";
import { rupees } from "../money";
import { withTransaction } from "../tx";
import { FakeScanner } from "../virus-scan";
import { approvedClaim } from "./claims-helper";
import type { ClaimType } from "../domain";
import type { CategoryKind } from "./claims-helper";
import { jpeg } from "./files";
import { k } from "./helpers";
import { addToPool } from "./money-helper";
import { Capture, makeStaff, makeStudent } from "./students-helper";

export const scanner = new FakeScanner();

/** Ends any pause (a manual one, or a reconciliation one) with two sponsors, so later tests can pay. */
export async function resumeIfPaused(db: Pool): Promise<void> {
  if (!(await currentPause(db))) return;
  const [a, b] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")];
  const pending = (await db.query<{ id: string }>("SELECT id FROM two_person_actions WHERE kind IN ('payments.resume', 'reconciliation.signoff') AND status = 'pending' AND expires_at > now()")).rows[0];
  const id = pending?.id ?? await requestResume(db, { sponsorPersonId: a, reason: "test clean-up" }, new Date(), k);
  await approvePending(db, { id, approvedBy: b }, {}, new Date(), k);
}
let n = 0;
/** A bank reference no other test uses. */
export const utr = () => `UTR${Date.now().toString(36).toUpperCase()}${n++}`;

/**
 * A student with verified bank details (a new account number unless one is given) and a claim that is READY TO PAY,
 * its money set aside.
 */
export async function readyClaim(db: Pool, opts: { amountRupees?: number; kind?: CategoryKind; verify?: boolean; accountNumber?: string; claimType?: ClaimType } = {}) {
  const amountRupees = opts.amountRupees ?? 1500;
  const s = await makeStudent(db);
  const checker = await makeStaff(db, "sponsor");
  const accountNumber = opts.accountNumber ?? `1${String(Date.now()).slice(-10)}${n++ % 10}`;
  await submitBankDetails(db, { studentPersonId: s.personId, holderName: "Priya Sharma", accountNumber, ifsc: "SBIN0001234", proofFile: jpeg("passbook") }, {}, new Date(), { delivery: new Capture(), baseUrl: "https://ssdf.example", scanner }, k);
  if (opts.verify !== false) {
    const v = (await db.query<{ id: string }>("SELECT id FROM bank_account_versions WHERE student_person_id = $1 AND status = 'pending_check'", [s.personId])).rows[0]!.id;
    await checkBankDetails(db, { versionId: v, sponsorPersonId: checker, nameMatches: true }, new Date(), k);
  }
  await addToPool(db, rupees(amountRupees));
  const claim = await approvedClaim(db, { amountRupees, kind: opts.kind, student: s.personId, claimType: opts.claimType });
  // Anything left waiting by other test files would hold this claim in the queue; fund it directly.
  await db.query("UPDATE claims SET status = 'cancelled' WHERE status = 'waiting_for_funds'").catch(() => undefined);
  expect(await withTransaction(db, (c) => fundApprovedClaim(c, { claimId: claim.id, actor: { kind: "system" } }, new Date(), k))).toBe("ready_to_pay");
  const due = (await sourceBalances(db, "claim", claim.id)).reserved!;
  return { s, claim, due };
}
