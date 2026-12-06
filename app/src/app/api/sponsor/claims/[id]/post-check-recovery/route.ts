import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { isClaimId } from "@/lib/claims";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { parseRupees } from "@/lib/money";
import { decidePostCheckRecovery } from "@/lib/post-checks";
import { domainErrorResponse } from "@/lib/route-errors";

const body = z.object({
  method: z.enum(["none", "return", "deduct"]),
  amountRupees: z.preprocess((v) => (v === "" || v === null ? undefined : v), z.number().positive().optional()),
});

// After a failed post-check (#55) a sponsor decides what is recovered: nothing, a return, or a deduction (all of what was paid unless an amount is given).
export const POST = withPermission("money.record_pay_confirm", async (req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  if (!isClaimId(id)) return json({ error: "not_found" }, 404);
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  let amountPaise: number | undefined;
  if (parsed.data.amountRupees !== undefined) {
    const p = parseRupees(parsed.data.amountRupees);
    if (p === null || p === 0) return json({ error: "invalid", message: "Enter the amount in rupees (up to 2 decimals)" }, 400);
    amountPaise = p;
  }
  try {
    return json(await decidePostCheckRecovery(getPool(), { claimId: id, sponsorPersonId: principal.personId, method: parsed.data.method, ...(amountPaise !== undefined ? { amountPaise } : {}) }));
  } catch (e) {
    return domainErrorResponse(e);
  }
});
