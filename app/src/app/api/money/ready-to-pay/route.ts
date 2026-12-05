import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { currentPause, dailyLimit } from "@/lib/payment-safety";
import { readyToPay } from "@/lib/payments";

// Claims to pay now: Emergency first, with the verified payee to copy into net banking and who is paying it.
// While payments are paused every claim shows the pause as its hold, and Pay is refused.
export const GET = withPermission("money.record_pay_confirm", async (_req, { principal }) => {
  const db = getPool();
  return json({ claims: await readyToPay(db, principal.personId), pause: await currentPause(db), today: await dailyLimit(db) });
});
