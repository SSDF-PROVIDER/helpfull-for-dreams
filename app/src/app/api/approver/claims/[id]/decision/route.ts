import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { isClaimId } from "@/lib/claims";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { decideClaim, REJECT_REASONS } from "@/lib/review";
import type { Decision, RejectReason } from "@/lib/review";
import { shareOfTotalCost } from "@/lib/instalments";
import { RATIONALE } from "@/lib/exceptions";
import { parseRupees } from "@/lib/money";
import { domainErrorResponse } from "@/lib/route-errors";

// FR-14: a decision may be marked exceptional, and one past the usual rules needs the rationale (the lib says which).
const exception = { exceptional: z.boolean().optional(), exceptionRationale: z.string().max(RATIONALE.max).optional() };
const body = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("approve"), ...exception }),
  // An amount in rupees, or (requirements v1.1, FR-08) a share of the claim's total cost, such as 60 for 60:40.
  z.object({ kind: z.literal("approve_part"), amountRupees: z.number().positive().optional(), sharePct: z.number().int().min(1).max(100).optional(), note: z.string().max(1000), ...exception }),
  z.object({ kind: z.literal("reject"), reason: z.enum(Object.keys(REJECT_REASONS) as [RejectReason, ...RejectReason[]]), note: z.string().max(1000), ...exception }),
  z.object({ kind: z.literal("ask_info"), question: z.string().max(1000) }),
  z.object({ kind: z.literal("conflict"), note: z.string().max(1000) }),
  z.object({ kind: z.literal("defer"), until: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), note: z.string().max(1000) }),
]);

// The approver decides a claim in their queue. Every decision needs a fresh authenticator check.
export const POST = withPermission("claim.decide", async (req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  if (!isClaimId(id)) return json({ error: "not_found" }, 404);
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    const b = parsed.data;
    const marked = b.kind === "approve" || b.kind === "approve_part" || b.kind === "reject" ? { marked: b.exceptional === true, rationale: b.exceptionRationale } : undefined;
    let decision: Decision;
    if (b.kind === "approve_part") {
      if ((b.amountRupees === undefined) === (b.sharePct === undefined)) return json({ error: "invalid", message: "Give an amount in rupees or a share of the total cost, not both" }, 400);
      const amountPaise = b.sharePct !== undefined ? await shareOfTotalCost(getPool(), id, b.sharePct) : parseRupees(b.amountRupees!);
      if (amountPaise === null || amountPaise === 0) return json({ error: "invalid", message: b.sharePct !== undefined ? "This claim has no total cost to take a share of: give an amount" : "Enter the amount in rupees (up to 2 decimals)" }, 400);
      decision = { kind: "approve_part", amountPaise, note: b.sharePct !== undefined ? `${b.sharePct}% of the total cost. ${b.note}` : b.note };
    } else if (b.kind === "approve") decision = { kind: "approve" };
    else if (b.kind === "reject") decision = { kind: "reject", reason: b.reason, note: b.note };
    else decision = b;
    return json(await decideClaim(getPool(), { claimId: id, personId: principal.personId, roles: principal.roles, decision, exception: marked }));
  } catch (e) {
    return domainErrorResponse(e);
  }
}, { stepUp: true });
