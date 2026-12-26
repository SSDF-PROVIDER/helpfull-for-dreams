import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { isClaimId } from "@/lib/claims";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { decideClaim, REJECT_REASONS } from "@/lib/review";
import type { Decision, RejectReason } from "@/lib/review";
import { parseRupees } from "@/lib/money";
import { domainErrorResponse } from "@/lib/route-errors";

const body = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("approve") }),
  z.object({ kind: z.literal("approve_part"), amountRupees: z.number().positive(), note: z.string().max(1000) }),
  z.object({ kind: z.literal("reject"), reason: z.enum(Object.keys(REJECT_REASONS) as [RejectReason, ...RejectReason[]]), note: z.string().max(1000) }),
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
    let decision: Decision;
    if (b.kind === "approve_part") {
      const amountPaise = parseRupees(b.amountRupees);
      if (amountPaise === null || amountPaise === 0) return json({ error: "invalid", message: "Enter the amount in rupees (up to 2 decimals)" }, 400);
      decision = { kind: "approve_part", amountPaise, note: b.note };
    } else decision = b;
    return json(await decideClaim(getPool(), { claimId: id, personId: principal.personId, roles: principal.roles, decision }));
  } catch (e) {
    return domainErrorResponse(e);
  }
}, { stepUp: true });
