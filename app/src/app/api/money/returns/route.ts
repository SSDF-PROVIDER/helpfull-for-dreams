import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { RETURN_STATUSES, listStudentReturns } from "@/lib/student-returns";
import type { ReturnStatus } from "@/lib/student-returns";

// Student returns (RET-...), newest first; ?status=unconfirmed for the ones to confirm.
export const GET = withPermission("money.record_pay_confirm", async (req, { principal }) => {
  const status = new URL(req.url).searchParams.get("status");
  if (status !== null && !(RETURN_STATUSES as readonly string[]).includes(status)) return json({ error: "invalid" }, 400);
  return json({ returns: await listStudentReturns(getPool(), principal.personId, { status: (status ?? undefined) as ReturnStatus | undefined }) });
});
