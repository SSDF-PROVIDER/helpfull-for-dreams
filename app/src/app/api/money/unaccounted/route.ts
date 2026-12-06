import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { listUnaccounted } from "@/lib/recovery";

// Claims past day 45 whose money is still not accounted for, oldest first.
export const GET = withPermission("money.record_pay_confirm", async () => json({ unaccounted: await listUnaccounted(getPool()) }));
