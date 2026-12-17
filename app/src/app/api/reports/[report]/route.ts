import { withPermission } from "@/lib/authz";
import { CSV_TYPE } from "@/lib/csv";
import { getPool } from "@/lib/db";
import { attachment, json, requestCtx } from "@/lib/http";
import { reportRole } from "@/lib/report-access";
import { auditExport, loadReport, reportFile } from "@/lib/reports";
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
    return attachment(f.body, CSV_TYPE, f.filename);
  } catch (e) {
    return domainErrorResponse(e);
  }
});
