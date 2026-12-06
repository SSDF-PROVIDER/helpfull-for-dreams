import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { recurringOf } from "@/lib/recurring";

// The student's monthly repeats, active first.
export const GET = withPermission("claim.submit_and_follow", async (_req, { principal }) => json({ recurring: await recurringOf(getPool(), principal.personId) }));
