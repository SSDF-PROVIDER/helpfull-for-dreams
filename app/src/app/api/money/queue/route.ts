import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { checkPool, fundsQueue } from "@/lib/funds";
import { json } from "@/lib/http";

// Sponsors see the claims waiting for funds, in the order they will be paid, and whether the pool is low.
export const GET = withPermission("money.record_pay_confirm", async () => {
  const db = getPool();
  return json({ queue: await fundsQueue(db), pool: await checkPool(db) });
});
