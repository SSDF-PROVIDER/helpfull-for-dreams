import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { studentClaimState } from "@/lib/lifecycle";

// A student's own status and whether they can start a new claim (for the app to show a clear message).
export const GET = withPermission("claim.submit_and_follow", async (_req, { principal }) => json(await studentClaimState(getPool(), principal.personId)));
