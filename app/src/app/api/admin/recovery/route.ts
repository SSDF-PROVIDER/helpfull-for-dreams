import { withPermission } from "@/lib/authz";
import { recoveryQueue } from "@/lib/contact";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";

// Who is asking for lost-access recovery. No contact details are shown to admins.
export const GET = withPermission("account.recovery_review", async () => json({ items: await recoveryQueue(getPool()) }), { stepUp: true });
