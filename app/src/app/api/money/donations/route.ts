import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { DONATION_STATUSES, listDonations, recordDonation } from "@/lib/donations";
import { TRANSFER_MODES } from "@/lib/money";
import { json } from "@/lib/http";
import { domainErrorResponse } from "@/lib/route-errors";
import { settleStatements } from "@/lib/statements";

const body = z.object({
  donor: z.object({ name: z.string(), pan: z.string().nullish(), email: z.string().nullish(), address: z.string().nullish() }),
  amountPaise: z.number().int(),
  mode: z.enum(TRANSFER_MODES),
  bankReference: z.string(),
  receivedOn: z.string(),
});

export const GET = withPermission("money.record_pay_confirm", async (req, { principal }) => {
  const status = new URL(req.url).searchParams.get("status");
  if (status !== null && !(DONATION_STATUSES as readonly string[]).includes(status)) return json({ error: "invalid" }, 400);
  return json({ donations: await listDonations(getPool(), principal.personId, { status: (status ?? undefined) as (typeof DONATION_STATUSES)[number] | undefined }) });
});

// A sponsor records a donation. It is unconfirmed, and not in the pool, until a different person confirms it, or a
// bank statement line already imported matches it ("record this donation" on an unmatched credit): that is tried at once.
export const POST = withPermission("money.record_pay_confirm", async (req, { principal }) => {
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    const pool = getPool();
    const recorded = await recordDonation(pool, { recordedBy: principal.personId, ...parsed.data });
    await settleStatements(pool).catch((e) => console.error("statement re-match after a donation failed", e)); // the next import does it
    return json(recorded, 201);
  } catch (e) {
    return domainErrorResponse(e);
  }
}, { stepUp: true });
