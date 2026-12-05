import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { listRefunds } from "@/lib/refunds";

// Refunds: approved ones still to pay first.
export const GET = withPermission("money.refund_writeoff_reconcile", async () => json({ refunds: await listRefunds(getPool()) }));
