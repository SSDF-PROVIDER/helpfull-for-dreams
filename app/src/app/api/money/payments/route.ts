import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json, requestCtx } from "@/lib/http";
import { TRANSFER_MODES } from "@/lib/money";
import { listPayments, recordPayment } from "@/lib/payments";
import { domainErrorResponse } from "@/lib/route-errors";
import { settleStatements } from "@/lib/statements";

const fields = z.object({
  claimId: z.string().uuid(), utr: z.string().max(40), mode: z.enum(TRANSFER_MODES), paidOn: z.string().max(10),
  amountPaise: z.coerce.number().int(), fromAccount: z.string().max(60),
});

export const GET = withPermission("money.record_pay_confirm", async (req, { principal }) => {
  const status = new URL(req.url).searchParams.get("status");
  if (status !== null && !["unconfirmed", "confirmed", "returned"].includes(status)) return json({ error: "invalid" }, 400);
  return json({ payments: await listPayments(getPool(), principal.personId, { status: (status ?? undefined) as "unconfirmed" | undefined }) });
});

// Record a payment made in net banking. Multipart form (fields above, optional "file": the bank's screenshot) or JSON.
// A sponsor or a volunteer (requirements v1.1): the amount is the approved one, and a sponsor confirms it.
export const POST = withPermission("payments.disburse", async (req, { principal }) => {
  let raw: Record<string, unknown>;
  let screenshot: Buffer | null = null;
  if (req.headers.get("content-type")?.startsWith("multipart/form-data")) {
    let form: FormData;
    try { form = await req.formData(); } catch { return json({ error: "invalid" }, 400); }
    raw = Object.fromEntries([...form.entries()].filter(([, v]) => typeof v === "string"));
    const file = form.get("file");
    if (file instanceof File && file.size > 0) screenshot = Buffer.from(await file.arrayBuffer());
  } else {
    raw = (await req.json().catch(() => null)) ?? {};
  }
  const parsed = fields.safeParse(raw);
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    const pool = getPool();
    const recorded = await recordPayment(pool, { ...parsed.data, paidBy: principal.personId, screenshot }, requestCtx(req));
    // A debit already on an imported statement (paid, recorded late) matches now; if this fails, the next import does it.
    await settleStatements(pool).catch((e) => console.error("statement re-match after a payment failed", e));
    return json(recorded, 201);
  } catch (e) {
    return domainErrorResponse(e);
  }
}, { stepUp: true });
