import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { readyToPay } from "@/lib/payments";

// Claims to pay now: Emergency first, with the verified payee to copy into net banking and who is paying it.
export const GET = withPermission("money.record_pay_confirm", async (_req, { principal }) => json({ claims: await readyToPay(getPool(), principal.personId) }));
