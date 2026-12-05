import { afterAll, describe, expect, it } from "vitest";
import { CLAIM_STATUSES } from "../claim-status";
import { ADMIN_STATUSES, CLAIM_TYPES, LIFECYCLE_STATUSES, PROOF_TYPES, STUDENT_STATUSES, SUPPORT_PERIODS } from "../domain";
import { DONATION_STATUSES } from "../donations";
import { TRANSFER_MODES } from "../money";
import { hasDb, testPool } from "./helpers";

const sorted = (a: readonly string[]) => [...a].sort();

describe.skipIf(!hasDb)("the lists in the code are the same as the lists in the database", () => {
  const db = testPool();
  afterAll(() => db.end());

  /** The words the DATABASE allows in a column, read from its own CHECK constraint, so nothing is copied into this test. */
  async function allowed(table: string, column: string): Promise<string[]> {
    const { rows } = await db.query<{ def: string }>(
      `SELECT pg_get_constraintdef(c.oid) AS def FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid
       WHERE t.relname = $1 AND c.contype = 'c' AND pg_get_constraintdef(c.oid) LIKE '%' || $2 || '%'`, [table, column]);
    return [...new Set(rows.flatMap((r) => [...r.def.matchAll(/'([a-z_]+)'::text/g)].map((m) => m[1]!)))].sort();
  }

  it("student statuses", async () => expect(await allowed("students", "status")).toEqual(sorted(STUDENT_STATUSES)));
  it("proof types", async () => expect(await allowed("fallback_applications", "proof_type")).toEqual(sorted(PROOF_TYPES)));
  it("support periods", async () => expect(await allowed("category_versions", "support_period")).toEqual(sorted(SUPPORT_PERIODS)));
  it("claim types", async () => expect(await allowed("category_versions", "claim_types")).toEqual(sorted(CLAIM_TYPES)));
  it("claim statuses", async () => expect((await allowed("claims", "status")).filter((v) => !["reimbursement", "advance", "staged"].includes(v))).toEqual(sorted(CLAIM_STATUSES)));
  it("donation statuses and modes", async () => {
    expect((await allowed("donations", "status")).filter((v) => !["person", "statement"].includes(v))).toEqual(sorted(DONATION_STATUSES));
    expect(await allowed("donations", "mode")).toEqual(sorted(TRANSFER_MODES));
    expect(await allowed("payments", "mode")).toEqual(sorted(TRANSFER_MODES));
  });
  it("the statuses an admin sets and the ones the dates set together cover every status", () => {
    expect(sorted([...new Set<string>([...ADMIN_STATUSES, ...LIFECYCLE_STATUSES])])).toEqual(sorted(STUDENT_STATUSES));
  });
});
