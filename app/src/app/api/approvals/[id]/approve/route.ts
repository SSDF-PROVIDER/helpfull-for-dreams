import { withSession } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { domainErrorResponse } from "@/lib/route-errors";
import { stepUpValid } from "@/lib/sessions";
import { SettingsError } from "@/lib/settings";
import { StaffAdminError, approvePending } from "@/lib/staff-admin";
import { StudentAdminError } from "@/lib/students-admin";
import { TwoPersonError } from "@/lib/two-person";

// Approve a request that is waiting for you (create or deactivate a sponsor/admin, a rules or global setting,
// a student's name, resuming payments). Anyone signed in may call it: the two-person rule checks that you hold the right role
// for that kind of request and are not the person who asked.
export const POST = withSession(async (_req, principal, routeCtx: { params: Promise<{ id: string }> }) => {
  if (!stepUpValid(principal.stepUpAt ?? null)) return json({ error: "step_up_required" }, 403);
  const { id } = await routeCtx.params;
  try {
    return json(await approvePending(getPool(), { id, approvedBy: principal.personId }));
  } catch (e) {
    if (e instanceof TwoPersonError) return json({ error: e.code, message: e.message }, e.code === "unknown_action" ? 404 : e.code === "same_person" || e.code.startsWith("not_authorized") ? 403 : 409);
    if (e instanceof StaffAdminError || e instanceof SettingsError || e instanceof StudentAdminError) return json({ error: e.code, message: e.message }, 400);
    return domainErrorResponse(e); // for example: payments are no longer paused
  }
});
