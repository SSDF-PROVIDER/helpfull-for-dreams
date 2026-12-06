import type { Pool } from "pg";
import { touchApprover } from "./approvers";
import { getClaim } from "./claims";
import type { Db } from "./db-types";
import { DomainError } from "./domain-error";
import { notify } from "./notifications";
import { accessOf } from "./review";
import type { Decider } from "./review";
import { withTransaction } from "./tx";

/**
 * The message thread on a claim (issue #53, plan v0 section 11): how the student and whoever reviews the claim talk.
 * Approvers never see a student's mobile or email, so this is the only way they reach the student. The student writes
 * on their own claim; a reviewer only while the claim is theirs to review (review.ts `accessOf`). Messages are kept as
 * written. The other side is told in the app and by email (never SMS).
 */
export class MessageError extends DomainError {
  declare code: "not_found" | "invalid" | "closed";
  constructor(code: MessageError["code"], message: string) { super(code, message, { not_found: 404, invalid: 400, closed: 409 }[code]); }
}

export const MAX_MESSAGE = 2000;
export type Author = { kind: "student"; personId: string } | ({ kind: "staff" } & Decider);
export interface ThreadItem { id: number; at: Date; from: "student" | "approver" | "sponsor"; mine: boolean; body: string }

export const messageBody = (s: string | undefined): string => {
  const b = (s ?? "").trim();
  if (b.length < 1 || b.length > MAX_MESSAGE) throw new MessageError("invalid", `Write a message (up to ${MAX_MESSAGE} characters)`);
  return b;
};

/** In which role this person takes part in the claim's thread, or null (it is not theirs: "not found"). */
async function roleIn(db: Db, claimId: string, who: Author): Promise<"student" | "approver" | "sponsor" | null> {
  const c = await getClaim(db, claimId);
  if (!c || c.status === "draft") return null;
  if (who.kind === "student") return c.studentPersonId === who.personId ? "student" : null;
  return accessOf(db, c, who);
}

/** The thread, oldest first. */
export async function claimThread(db: Db, claimId: string, who: Author): Promise<ThreadItem[]> {
  if (!(await roleIn(db, claimId, who))) throw new MessageError("not_found", "Unknown claim");
  const { rows } = await db.query<{ id: string; created_at: Date; author_role: ThreadItem["from"]; author_person_id: string; body: string }>(
    "SELECT id, created_at, author_role, author_person_id, body FROM claim_messages WHERE claim_id = $1 ORDER BY id", [claimId]);
  return rows.map((r) => ({ id: Number(r.id), at: r.created_at, from: r.author_role, mine: r.author_person_id === who.personId, body: r.body }));
}

/**
 * Writes a message on the claim. From a reviewer, the student is told; from the student, the approver it is assigned
 * to is told (a claim waiting for a sponsor is read when one opens it).
 */
export async function postClaimMessage(pool: Pool, p: { claimId: string; author: Author; body: string }, now = new Date()): Promise<ThreadItem> {
  const body = messageBody(p.body);
  return withTransaction(pool, async (db) => {
    const role = await roleIn(db, p.claimId, p.author);
    if (!role) throw new MessageError("not_found", "Unknown claim");
    const c = (await getClaim(db, p.claimId, { lock: true }))!;
    const id = (await db.query<{ id: string }>(
      "INSERT INTO claim_messages (claim_id, author_person_id, author_role, body, created_at) VALUES ($1,$2,$3,$4,$5) RETURNING id",
      [c.id, p.author.personId, role, body, now])).rows[0]!.id;
    if (role === "student") {
      const assignee = (await db.query<{ a: string | null }>("SELECT assigned_approver_id AS a FROM claims WHERE id = $1", [c.id])).rows[0]!.a;
      if (assignee) await notify(db, { personId: assignee, template: "claim.message_from_student", vars: { claim: c.ref }, dedupeKey: `claim.message:${id}` }, now);
    } else {
      if (role === "approver") await touchApprover(db, p.author.personId, now);
      await notify(db, { personId: c.studentPersonId, template: "claim.message", vars: { claim: c.ref }, dedupeKey: `claim.message:${id}` }, now);
    }
    return { id: Number(id), at: now, from: role, mine: true, body };
  });
}
