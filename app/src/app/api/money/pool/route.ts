import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { poolSummary, verifyLedger } from "@/lib/ledger";

// Sponsors see the pool (money free to pay claims), what is set aside or waiting, and whether the ledger adds up.
export const GET = withPermission("money.record_pay_confirm", async () => {
  const db = getPool();
  return json({ ...(await poolSummary(db)), ledger: await verifyLedger(db) });
});
