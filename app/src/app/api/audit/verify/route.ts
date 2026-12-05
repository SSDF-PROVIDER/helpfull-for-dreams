import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { verifyAuditChain } from "@/lib/staff-admin";

// Recomputes the whole audit chain. Owners and sponsors only (admins and approvers see just their own actions).
export const GET = withPermission("audit.view", async (_req, { principal }) => {
  if (!principal.roles.includes("owner") && !principal.roles.includes("sponsor")) return json({ error: "forbidden" }, 403);
  return json(await verifyAuditChain(getPool()));
});
