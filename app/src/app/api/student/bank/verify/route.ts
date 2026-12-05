import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { verifyBankChange } from "@/lib/bank";
import { getPool } from "@/lib/db";
import { json, requestCtx } from "@/lib/http";
import { domainErrorResponse } from "@/lib/route-errors";

const body = z.object({ code: z.string().max(10) });

// The code confirms a bank change: a sponsor checks it, and it can be paid 48 hours later at the earliest.
export const POST = withPermission("profile.edit_own", async (req, { principal }) => {
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    return json(await verifyBankChange(getPool(), { studentPersonId: principal.personId, code: parsed.data.code }, requestCtx(req)));
  } catch (e) {
    return domainErrorResponse(e);
  }
});
