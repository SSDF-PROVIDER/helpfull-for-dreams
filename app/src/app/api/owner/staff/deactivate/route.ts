import { z } from "zod";
import { CREATABLE_ROLES, isOneOwnerRole } from "@/lib/permissions";
import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { StaffAdminError, deactivateAlone, proposeDeactivation } from "@/lib/staff-admin";
import { TwoPersonError } from "@/lib/two-person";

const body = z.object({ personId: z.string().uuid(), role: z.enum(CREATABLE_ROLES) });

// An owner removes a reviewer at once; deactivating any other role needs a second owner to approve.
export const POST = withPermission("staff.create_and_settings", async (req, { principal }) => {
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    if (isOneOwnerRole(parsed.data.role)) { await deactivateAlone(getPool(), { deactivatedBy: principal.personId, ...parsed.data }); return json({ done: true }); }
    return json({ id: await proposeDeactivation(getPool(), { proposedBy: principal.personId, ...parsed.data }) });
  } catch (e) {
    if (e instanceof StaffAdminError) return json({ error: e.code, message: e.message }, 400);
    if (e instanceof TwoPersonError) return json({ error: e.code, message: e.message }, 403);
    throw e;
  }
}, { stepUp: true });
