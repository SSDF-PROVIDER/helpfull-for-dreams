import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { reviewProof } from "@/lib/course-proof";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { domainErrorResponse } from "@/lib/route-errors";

const body = z.object({ verified: z.boolean(), note: z.string().max(500).optional() });

// A sponsor reviews a course's completion proof: verified releases part 2; rejected (with what is wrong) goes back to the student.
export const POST = withPermission("course.decide_and_verify_proof", async (req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    return json(await reviewProof(getPool(), { claimId: id, sponsorPersonId: principal.personId, ...parsed.data }));
  } catch (e) {
    return domainErrorResponse(e);
  }
});
