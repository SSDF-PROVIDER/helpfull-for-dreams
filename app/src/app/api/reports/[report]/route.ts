import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json, requestCtx } from "@/lib/http";
import { auditExport, loadReport, reportFile, reportRole } from "@/lib/reports";
import { domainErrorResponse } from "@/lib/route-errors";

// A report as JSON, or as a CSV file with ?format=csv (the download is written in the audit log).
// Sponsors and owners see every report; an approver only their own row of the approver report (lib/reports.ts).
export const GET = withPermission("audit.view", async (req, { principal }, routeCtx: { params: Promise<{ report: string }> }) => {
  const { report } = await routeCtx.params;
  const url = new URL(req.url);
  const q = Object.fromEntries(["from", "to", "month", "by"].flatMap((k) => (url.searchParams.get(k) ? [[k, url.searchParams.get(k)!]] : [])));
  try {
    const loaded = await loadReport(getPool(), principal, report, q);
    if (url.searchParams.get("format") !== "csv") return json(loaded);
    await auditExport(getPool(), { personId: principal.personId, role: reportRole(principal.roles), report, period: loaded.period }, requestCtx(req));
    const f = reportFile(loaded);
    return new Response(f.body, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${f.filename}"`, "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
  } catch (e) {
    return domainErrorResponse(e);
  }
});
