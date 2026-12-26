import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { saveDraft } from "@/lib/claim-form";
import type { ClaimItem } from "@/lib/claim-form";
import { getPool } from "@/lib/db";
import { CLAIM_TYPES, EMERGENCY_KINDS } from "@/lib/domain";
import { json } from "@/lib/http";
import { AMOUNT_PROBLEM, parseRupees } from "@/lib/money";
import { domainErrorResponse } from "@/lib/route-errors";

// The form speaks rupees; the function speaks paise. Over-long text is refused by the form rules, in words.
const text = z.string().max(2000).optional();
const body = z.object({
  claimId: z.string().uuid().optional(), categoryId: z.string().uuid().optional(), claimType: z.enum(CLAIM_TYPES).optional(), linkedClaimId: z.string().uuid().optional(),
  amount: z.number().nullable().optional(), purpose: text, billNumber: text, vendor: text, billDate: z.string().max(10).optional(), courseEndDate: z.string().max(10).optional(), emergencyKind: z.enum(EMERGENCY_KINDS).optional(),
  items: z.array(z.object({ description: z.string().max(2000), price: z.number() })).max(200).optional(),
  // Requirements v1.1: what it costs in all and money from elsewhere (FR-05), the institute's dates (FR-07), approved later support (FR-09).
  totalCost: z.number().nullable().optional(), otherFunding: z.number().nullable().optional(), otherFundingNote: text,
  instalments: z.array(z.object({ dueOn: z.string().max(10), amount: z.number() })).max(50).optional(),
  laterSupportId: z.string().uuid().optional(),
});

// A student saves their draft claim (a new one needs category and type). Submitting is a separate step.
export const POST = withPermission("claim.submit_and_follow", async (req, { principal }) => {
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  const { amount, items, totalCost, otherFunding, instalments, ...rest } = parsed.data;
  // Below zero, and too many decimals, are said apart (#152): a student who typed -100 is not told about decimals.
  const bad: string[] = [], notPositive: string[] = [];
  const money = (rupees: number, label: string): number => {
    if (rupees <= 0) { notPositive.push(label); return 0; }
    const paise = parseRupees(rupees); if (paise === null) bad.push(label); return paise ?? 0;
  };
  const amountPaise = amount == null ? amount : money(amount, "amount");
  const itemList: ClaimItem[] | undefined = items?.map((i, n) => ({ description: i.description, amountPaise: money(i.price, `item ${n + 1} price`) }));
  const totalCostPaise = totalCost == null ? totalCost : money(totalCost, "total cost");
  // Other funding may be nothing at all (0).
  const otherFundingPaise = otherFunding == null ? otherFunding : otherFunding === 0 ? 0 : money(otherFunding, "other funding");
  const schedule = instalments?.map((x, n) => ({ dueOn: x.dueOn, amountPaise: money(x.amount, `institute amount ${n + 1}`) }));
  const problems = [...(notPositive.length > 0 ? [`${notPositive.join(", ")}: ${AMOUNT_PROBLEM.notPositive}`] : []), ...(bad.length > 0 ? [`${bad.join(", ")}: ${AMOUNT_PROBLEM.format}`] : [])];
  if (problems.length > 0) return json({ error: "invalid", problems }, 400);
  try {
    const view = await saveDraft(getPool(), { studentPersonId: principal.personId, ...rest, amountPaise, items: itemList, totalCostPaise, otherFundingPaise, instalments: schedule });
    return json({ id: view.claim.id, ref: view.claim.ref, status: view.claim.status, amountPaise: view.claim.amountRequestedPaise, expiresAt: view.claim.timerDueAt, details: view.details });
  } catch (e) {
    return domainErrorResponse(e);
  }
});
