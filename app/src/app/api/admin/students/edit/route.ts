import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json, requestCtx } from "@/lib/http";
import { StudentAdminError, editStudent } from "@/lib/students-admin";

// Contact and bank fields are refused by the function itself, whatever is sent.
const body = z.object({ personId: z.string().uuid(), changes: z.record(z.string(), z.unknown()), reason: z.string().max(500) });

export const POST = withPermission("student.edit_record", async (req, { principal }) => {
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    return json(await editStudent(getPool(), { adminId: principal.personId, ...parsed.data }, requestCtx(req)));
  } catch (e) {
    if (e instanceof StudentAdminError) return json({ error: e.code, message: e.message }, e.code === "unknown_student" ? 404 : e.code === "id_taken" ? 409 : 400);
    throw e;
  }
}, { stepUp: true });
