import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { attachment } from "@/lib/http";
import { myData, myDataPdf } from "@/lib/privacy";
import { domainErrorResponse } from "@/lib/route-errors";

// Download my data (#82): what the fund holds about the student, as JSON (?format=json, the default) or PDF (?format=pdf).
// Never cached; each download is recorded in the audit log.
export const GET = withPermission("claim.submit_and_follow", async (req, { principal }) => {
  const format = new URL(req.url).searchParams.get("format") === "pdf" ? "pdf" : "json";
  try {
    const d = await myData(getPool(), principal.personId);
    const day = d.generatedAt.slice(0, 10);
    const filename = `my-data-${day}.${format}`;
    if (format === "pdf") return attachment(Buffer.from(await myDataPdf(d)), "application/pdf", filename);
    return attachment(JSON.stringify(d, null, 2), "application/json; charset=utf-8", filename);
  } catch (e) {
    return domainErrorResponse(e);
  }
});
