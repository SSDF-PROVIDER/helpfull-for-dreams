import { withPermission } from "@/lib/authz";
import { myBankDetails, submitBankDetails } from "@/lib/bank";
import { getPool } from "@/lib/db";
import { json, requestCtx } from "@/lib/http";
import { domainErrorResponse } from "@/lib/route-errors";

// The student's own bank details (last 4 digits only) and any change in progress.
export const GET = withPermission("profile.edit_own", async (_req, { principal }) => json(await myBankDetails(getPool(), principal.personId)));

// Multipart form: holderName, accountNumber, ifsc, optional upiId, and "file" (passbook page or cancelled cheque).
// A change answers "otp_sent": confirm it with the code at /api/student/bank/verify.
export const POST = withPermission("profile.edit_own", async (req, { principal }) => {
  let form: FormData;
  try { form = await req.formData(); } catch { return json({ error: "invalid" }, 400); }
  const file = form.get("file");
  const text = (k: string) => { const v = form.get(k); return typeof v === "string" ? v : ""; };
  if (!(file instanceof File)) return json({ error: "invalid", problems: ["photo: attach the passbook page or a cancelled cheque"] }, 400);
  try {
    return json(await submitBankDetails(getPool(), {
      studentPersonId: principal.personId, holderName: text("holderName"), accountNumber: text("accountNumber"), ifsc: text("ifsc"), upiId: text("upiId") || null,
      proofFile: Buffer.from(await file.arrayBuffer()),
    }, requestCtx(req)));
  } catch (e) {
    return domainErrorResponse(e);
  }
});
