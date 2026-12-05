import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { domainErrorResponse } from "@/lib/route-errors";
import { markBankLine } from "@/lib/statements";

const body = z.object({ as: z.enum(["bank_charge", "interest"]), note: z.string().max(500) });

// An unmatched line that is the bank's own (charges going out, interest coming in): it enters the ledger.
export const POST = withPermission("money.record_pay_confirm", async (req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    return json(await markBankLine(getPool(), { lineId: id, markedBy: principal.personId, ...parsed.data }));
  } catch (e) {
    return domainErrorResponse(e);
  }
}, { stepUp: true });
