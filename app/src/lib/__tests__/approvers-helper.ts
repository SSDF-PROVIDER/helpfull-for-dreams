import type { Pool } from "pg";
import { DAY_MS } from "../time";
import { makeStaff } from "./students-helper";

/** An approver set up directly (as if two sponsors had created them), with the approver role. */
export async function makeApprover(db: Pool, o: { limitRupees?: number; capRupees?: number; healthCleared?: boolean; lastActive?: Date; termUntil?: Date } = {}): Promise<string> {
  const person = await makeStaff(db, "approver");
  const [a, b] = [await makeStaff(db, "sponsor"), await makeStaff(db, "sponsor")];
  const now = new Date();
  await db.query(
    `INSERT INTO approvers (person_id, limit_paise, daily_cap_paise, health_cleared, term_until, last_active_at, created_by, approved_by, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9)`,
    [person, (o.limitRupees ?? 15_000) * 100, (o.capRupees ?? 50_000) * 100, o.healthCleared ?? false, o.termUntil ?? new Date(now.getTime() + 300 * DAY_MS), o.lastActive ?? now, a, b, now],
  );
  return person;
}
