import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { TRANSFER_MODES } from "@/lib/money";
import { domainErrorResponse } from "@/lib/route-errors";
import { settleStatements } from "@/lib/statements";
import { listStudentReturns, recordStudentReturn } from "@/lib/student-returns";

const body = z.object({ claimId: z.string().uuid(), amountPaise: z.number().int(), mode: z.enum(TRANSFER_MODES), utr: z.string().max(40), paidOn: z.string(), reason: z.string().max(500) });

// The student's own returns.
export const GET = withPermission("claim.submit_and_follow", async (_req, { principal }) =>
  json({ returns: await listStudentReturns(getPool(), principal.personId, { studentPersonId: principal.personId }) }));

// The student paid money back into the trust account for one of their claims and enters the UTR. A sponsor, or the
// bank statement, confirms it.
export const POST = withPermission("claim.submit_and_follow", async (req, { principal }) => {
  const parsed = body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid" }, 400);
  try {
    const pool = getPool();
    const recorded = await recordStudentReturn(pool, { studentPersonId: principal.personId, ...parsed.data });
    await settleStatements(pool).catch((e) => console.error("statement re-match after a return failed", e)); // already on a statement: confirmed now
    return json(recorded, 201);
  } catch (e) {
    return domainErrorResponse(e);
  }
});
