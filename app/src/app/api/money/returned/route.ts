import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { listReturned } from "@/lib/payment-returns";

// Claims whose payment came back, and whether the student has sent new bank details yet.
export const GET = withPermission("money.record_pay_confirm", async () => json({ claims: await listReturned(getPool()) }));
