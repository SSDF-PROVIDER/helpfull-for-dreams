import { z } from "zod";
import { CREATABLE_ROLES } from "@/lib/permissions";
import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { StaffAdminError, proposeStaff } from "@/lib/staff-admin";
import { AuthError } from "@/lib/staff-auth";
import { TwoPersonError } from "@/lib/two-person";

const body = z.object({ name: z.string().min(1).max(120), email: z.string().max(200), role: z.enum(CREATABLE_ROLES) });

// An owner proposes a new sponsor or admin. A second owner must approve before any invite exists.
export const POST = withPermission("staff.create_and_settings", async (req, { principal }) => {
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    return json({ id: await proposeStaff(getPool(), { proposedBy: principal.personId, ...parsed.data }) });
  } catch (e) {
    if (e instanceof StaffAdminError || e instanceof AuthError) return json({ error: e.code, message: e.message }, 400);
    if (e instanceof TwoPersonError) return json({ error: e.code, message: e.message }, 403);
    throw e;
  }
}, { stepUp: true });
