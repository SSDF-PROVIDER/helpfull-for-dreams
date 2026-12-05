import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { proposeCategoryChange } from "@/lib/categories";
import type { CategoryData } from "@/lib/categories";
import { getPool } from "@/lib/db";
import { DomainError } from "@/lib/domain-error";
import { CLAIM_TYPES, SUPPORT_PERIODS } from "@/lib/domain";
import { json } from "@/lib/http";
import { parseRupees } from "@/lib/money";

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
});

// A sponsor proposes adding, changing, retiring or reopening a category. A different sponsor must approve it.
export const POST = withPermission("rules.manage", async (req, { principal }) => {
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  const { op, categoryId, reason, min, typical, max, allowAdvance, allowStaged, ...rest } = parsed.data;
  const data: Partial<CategoryData> = { ...rest };
  const bad: string[] = [];
  for (const [field, key, rupees] of [["Min", "minPaise", min], ["Typical", "typicalPaise", typical], ["Max", "maxPaise", max]] as const) {
    if (rupees === undefined) continue;
    const paise = parseRupees(rupees);
    if (paise === null) bad.push(field); else data[key] = paise;
  }
  if (bad.length > 0) return json({ error: "invalid", problems: [`${bad.join(", ")}: enter an amount in rupees, at most two decimals`] }, 400);
  if (allowAdvance !== undefined || allowStaged !== undefined) data.claimTypes = CLAIM_TYPES.filter((t) => t === "reimbursement" || (t === "advance" && allowAdvance) || (t === "staged" && allowStaged));
  try {
    return json({ id: await proposeCategoryChange(getPool(), { proposedBy: principal.personId, op, categoryId, reason, data }) });
  } catch (e) {
    if (e instanceof DomainError) return json({ error: e.code, message: e.message, ...e.extra }, e.status);
    throw e;
  }
}, { stepUp: true });
