import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { approveCategoryChange, proposeCategoryChange } from "../categories";
import { createDraft, moveClaim, submitClaim } from "../claims";
import type { Actor, Claim } from "../claims";
import type { ClaimType } from "../domain";
import { rupees } from "../money";
import { k } from "./helpers";
import { makeStaff, makeStudent } from "./students-helper";

export type CategoryKind = "normal" | "emergency" | "course";
const made = new Map<string, string>();

/** A category in force (proposed and approved by two sponsors), one per kind per test run. */
export async function makeCategory(db: Pool, kind: CategoryKind = "normal"): Promise<string> {
  const have = made.get(kind);
  if (have) return have;
  const [a, b] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")];
  const id = await proposeCategoryChange(db, { proposedBy: a, op: "create", reason: "test", data: {
    name: `${kind} ${randomUUID().slice(0, 8)}`, group: "Test", description: "", supportPeriod: "per_incident",
    minPaise: rupees(100), typicalPaise: rupees(1000), maxPaise: rupees(100_000),
    claimTypes: kind === "course" ? ["reimbursement", "staged"] : ["reimbursement", "advance"], health: false, emergency: kind === "emergency",
  } }, new Date(), k);
  const categoryId = (await approveCategoryChange(db, { id, approvedBy: b }, new Date(), k)).categoryId;
  made.set(kind, categoryId);
  return categoryId;
}

/** A new student's draft claim. */
export async function draftClaim(db: Pool, opts: { amountRupees?: number | null; kind?: CategoryKind; at?: Date; student?: string; claimType?: ClaimType } = {}): Promise<Claim & { student: string }> {
  const s = opts.student ? { personId: opts.student } : await makeStudent(db);
  const kind = opts.kind ?? "normal";
  const c = await createDraft(db, {
    studentPersonId: s.personId, categoryId: await makeCategory(db, kind), claimType: opts.claimType ?? (kind === "course" ? "staged" : "reimbursement"),
    amountRequestedPaise: opts.amountRupees === null ? null : rupees(opts.amountRupees ?? 1500),
  }, opts.at ?? new Date(), k);
  return { ...c, student: s.personId };
}

/** A claim an approver has just approved (submitted, routed, approved), not yet funded. */
export async function approvedClaim(db: Pool, opts: { amountRupees?: number; kind?: CategoryKind; at?: Date; student?: string; claimType?: ClaimType } = {}): Promise<Claim & { student: string }> {
  const at = opts.at ?? new Date();
  const c = await draftClaim(db, opts);
  await submitClaim(db, { claimId: c.id, studentPersonId: c.student }, at, k);
  await moveClaim(db, { claimId: c.id, to: "awaiting_approver", actor: { kind: "system" } }, at, k);
  const approver: Actor = { kind: "staff", personId: await makeStaff(db, "approver"), role: "approver" };
  await moveClaim(db, { claimId: c.id, to: "approved", actor: approver }, at, k);
  return c;
}
