import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { myData, myDataPdf } from "@/lib/privacy";
import { domainErrorResponse } from "@/lib/route-errors";

// Download my data (#82): what the fund holds about the student, as JSON (?format=json, the default) or PDF (?format=pdf).
// Never cached; each download is recorded in the audit log.
export const GET = withPermission("claim.submit_and_follow", async (req, { principal }) => {
  const format = new URL(req.url).searchParams.get("format") === "pdf" ? "pdf" : "json";
  try {
    const d = await myData(getPool(), principal.personId);
    const day = d.generatedAt.slice(0, 10);
    const headers = { "Cache-Control": "no-store", "Content-Disposition": `attachment; filename="my-data-${day}.${format}"` };
    if (format === "pdf") return new Response(Buffer.from(await myDataPdf(d)), { headers: { ...headers, "Content-Type": "application/pdf" } });
    return new Response(JSON.stringify(d, null, 2), { headers: { ...headers, "Content-Type": "application/json; charset=utf-8" } });
  } catch (e) {
    return domainErrorResponse(e);
  }
});
