import { withPermission } from "@/lib/authz";
import { claimNotes, getClaim } from "@/lib/claims";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";

// Staff notes on a claim: the bill clock, and the follow-up of money not accounted for (never shown to the student).
export const GET = withPermission("bill.verify", async (_req, _ctx, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  const db = getPool();
  if (!(await getClaim(db, id))) return json({ error: "not_found" }, 404);
  return json({ notes: await claimNotes(db, id) });
});
