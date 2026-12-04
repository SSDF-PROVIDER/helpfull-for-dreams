import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { fallbackQueue } from "@/lib/fallback";
import { json } from "@/lib/http";

// Admin queue: exceptions only. Shows what the student typed next to the roll list.
export const GET = withPermission("rolllist.import_and_review_proofs", async () => json({ items: await fallbackQueue(getPool()) }), { stepUp: true });
