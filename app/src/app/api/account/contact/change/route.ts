import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { requestContactChange } from "@/lib/contact";
import { getPool } from "@/lib/db";
import { json, requestCtx } from "@/lib/http";
import { StudentAuthError } from "@/lib/otp";

const body = z.object({ field: z.enum(["mobile", "email"]), newValue: z.string().min(3).max(200) });

// A student changes their own mobile or email: code to the new contact, then a 48 hour wait.
export const POST = withPermission("profile.edit_own", async (req, { principal }) => {
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    return json(await requestContactChange(getPool(), { personId: principal.personId, ...parsed.data }, requestCtx(req)));
  } catch (e) {
    if (e instanceof StudentAuthError) return json({ error: e.code, details: e.details }, 400);
    throw e;
  }
});
