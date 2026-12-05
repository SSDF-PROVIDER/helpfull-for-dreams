import type { Pool } from "pg";
import { post } from "../ledger";
import { withTransaction } from "../tx";

/** Puts confirmed money in the pool, as a confirmed donation would (tests only). */
export const addToPool = (db: Pool, paise: number) => withTransaction(db, (c) => post(c, {
  kind: "test.fund", createdBy: null, sourceType: "test", sourceId: `test-${Math.random().toString(36).slice(2)}`,
  lines: [{ account: "trust_bank", amountPaise: paise }, { account: "sponsor_funds", amountPaise: -paise }],
}));
