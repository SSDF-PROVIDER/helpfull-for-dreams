import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { sponsorPostChecks } from "@/lib/post-checks";

// Post-checks no approver holds, and failed ones waiting for a recovery decision (#55).
export const GET = withPermission("money.record_pay_confirm", async () => json(await sponsorPostChecks(getPool())));
