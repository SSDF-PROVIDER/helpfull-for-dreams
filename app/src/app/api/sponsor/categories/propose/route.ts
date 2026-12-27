import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { proposeCategoryChange } from "@/lib/categories";
import type { CategoryData } from "@/lib/categories";
import { getPool } from "@/lib/db";
import { CLAIM_TYPES, SUPPORT_PERIODS } from "@/lib/domain";
import { json } from "@/lib/http";
import { AMOUNT_PROBLEM, parseRupees } from "@/lib/money";
import { REVIEW_CYCLES } from "@/lib/review-cycles";
import { domainErrorResponse } from "@/lib/route-errors";

// The form speaks rupees and tick boxes; the function speaks paise and a list of claim types.
const money = z.number().optional();
const text = z.string().max(1000).optional(); // the real length limits are checked, in words, by the category rules
const body = z.object({
  op: z.enum(["create", "edit", "retire", "restore"]),
  categoryId: z.string().uuid().optional(),
  reason: z.string().max(500),
  name: text, group: text, description: text,
  supportPeriod: z.enum(SUPPORT_PERIODS).optional(),
  min: money, typical: money, max: money,
  allowAdvance: z.boolean().optional(), allowStaged: z.boolean().optional(), health: z.boolean().optional(), emergency: z.boolean().optional(),
  openFrom: z.string().max(10).optional(), openUntil: z.string().max(10).optional(), // "" is no date
  quotationRequired: z.boolean().optional(),
  reviewCycle: z.union([z.enum(REVIEW_CYCLES), z.literal("")]).optional(), // "" is none
  reviewDay: z.union([z.number(), z.literal("")]).optional(),
});

// A sponsor proposes adding, changing, retiring or reopening a category. A different sponsor must approve it.
export const POST = withPermission("rules.manage", async (req, { principal }) => {
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  const { op, categoryId, reason, min, typical, max, allowAdvance, allowStaged, openFrom, openUntil, reviewCycle, reviewDay, ...rest } = parsed.data;
  const data: Partial<CategoryData> = { ...rest };
  if (reviewCycle !== undefined) data.reviewCycle = reviewCycle || null;
  if (reviewDay !== undefined) data.reviewDay = reviewDay === "" ? null : reviewDay;
  if (openFrom !== undefined) data.openFrom = openFrom || null;
  if (openUntil !== undefined) data.openUntil = openUntil || null;
  const bad: string[] = [];
  for (const [field, key, rupees] of [["Min", "minPaise", min], ["Typical", "typicalPaise", typical], ["Max", "maxPaise", max]] as const) {
    if (rupees === undefined) continue;
    const paise = parseRupees(rupees);
    if (paise === null) bad.push(field); else data[key] = paise;
  }
  if (bad.length > 0) return json({ error: "invalid", problems: [`${bad.join(", ")}: ${AMOUNT_PROBLEM.format}`] }, 400);
  if (allowAdvance !== undefined || allowStaged !== undefined) data.claimTypes = CLAIM_TYPES.filter((t) => t === "reimbursement" || (t === "advance" && allowAdvance) || (t === "staged" && allowStaged));
  try {
    return json({ id: await proposeCategoryChange(getPool(), { proposedBy: principal.personId, op, categoryId, reason, data }) });
  } catch (e) {
    return domainErrorResponse(e);
  }
}, { stepUp: true });
