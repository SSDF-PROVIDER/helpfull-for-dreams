import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { isClaimId } from "@/lib/claims";
import { REFLECTION_KEYS, REFLECTION_LIMITS, submitReflection } from "@/lib/course-proof";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { domainErrorResponse } from "@/lib/route-errors";

const body = z.object(Object.fromEntries(REFLECTION_KEYS.map((k) => [k, z.string().max(REFLECTION_LIMITS.max + 100)])) as Record<(typeof REFLECTION_KEYS)[number], z.ZodString>);

// The student writes their learning reflection for a course's second part, instead of or as well as a certificate.
export const POST = withPermission("claim.submit_and_follow", async (req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  if (!isClaimId(id)) return json({ error: "not_found" }, 404);
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid", message: "Please answer every question" }, 400);
  try {
    await submitReflection(getPool(), { claimId: id, studentPersonId: principal.personId, answers: parsed.data });
    return json({ status: "proof_submitted" });
  } catch (e) {
    return domainErrorResponse(e);
  }
});
