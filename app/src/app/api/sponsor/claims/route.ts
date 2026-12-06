import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { sponsorQueue } from "@/lib/review";

// What waits for the sponsors: claims no approver could take, and second approvals no approver holds (#50).
// Approvers also hold claim.decide; this list is a sponsor's only.
export const GET = withPermission("claim.decide", async (_req, { principal }) => {
  if (!principal.roles.includes("sponsor")) return json({ error: "forbidden" }, 403);
  return json({ claims: await sponsorQueue(getPool(), principal.personId) });
});
