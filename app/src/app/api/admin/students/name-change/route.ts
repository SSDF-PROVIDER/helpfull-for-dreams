import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { StudentAdminError, proposeNameChange } from "@/lib/students-admin";
import { TwoPersonError } from "@/lib/two-person";

const body = z.object({ personId: z.string().uuid(), newName: z.string().min(1).max(120), reason: z.string().max(500) });

// A name change waits for a second admin or a sponsor to approve it (GET /api/approvals shows it to them).
export const POST = withPermission("student.edit_record", async (req, { principal }) => {
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    return json({ id: await proposeNameChange(getPool(), { adminId: principal.personId, ...parsed.data }) });
  } catch (e) {
    if (e instanceof StudentAdminError) return json({ error: e.code, message: e.message }, e.code === "unknown_student" ? 404 : 400);
    if (e instanceof TwoPersonError) return json({ error: e.code, message: e.message }, 403);
    throw e;
  }
}, { stepUp: true });
