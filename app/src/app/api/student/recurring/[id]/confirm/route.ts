import { z } from "zod";
import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { FileError, UPLOAD } from "@/lib/file-check";
import { json, requestCtx } from "@/lib/http";
import { confirmMonth } from "@/lib/recurring";
import { domainErrorResponse } from "@/lib/route-errors";

/** A little room over the file limit for the form's other fields. */
const BODY_LIMIT = UPLOAD.maxBytes + 64 * 1024;
const fields = z.object({
  billNumber: z.string().max(100), billDate: z.string().max(10), amountPaise: z.coerce.number().int().positive(),
  declarationVersion: z.string().max(50), accepted: z.enum(["true", "false"]),
});

// The student confirms this month with its receipt (multipart: file, billNumber, billDate, amountPaise, declarationVersion, accepted).
// The same amount as the first month is approved automatically; a different amount waits for an approver.
export const POST = withPermission("claim.submit_and_follow", async (req, { principal }, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  if (Number(req.headers.get("content-length") ?? 0) > BODY_LIMIT) return domainErrorResponse(new FileError("too_large", "That file is too large", 413));
  const form = await req.formData().catch(() => null);
  const file = form?.get("file");
  const parsed = fields.safeParse(Object.fromEntries([...(form?.entries() ?? [])].filter(([k]) => k !== "file")));
  if (!(file instanceof File) || !parsed.success) return json({ error: "invalid" }, 400);
  try {
    const claim = await confirmMonth(getPool(), {
      studentPersonId: principal.personId, recurringId: id, file: Buffer.from(await file.arrayBuffer()),
      billNumber: parsed.data.billNumber, billDate: parsed.data.billDate, amountPaise: parsed.data.amountPaise,
      declarationVersion: parsed.data.declarationVersion, accepted: parsed.data.accepted === "true",
    }, requestCtx(req));
    return json({ claimId: claim.id, ref: claim.ref, status: claim.status }, 201);
  } catch (e) {
    return domainErrorResponse(e);
  }
});
