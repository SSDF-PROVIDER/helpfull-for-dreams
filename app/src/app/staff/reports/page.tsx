import { t, tr } from "@/i18n";
import { Alert, Card, DataTable, PageHeader, Stat } from "@/components/ui";
import { DownloadButton } from "@/components/client/download-button";
import { AppShell, roleLabel, staffNav } from "@/components/shell";
import { notFound } from "next/navigation";
import { getPool } from "@/lib/db";
import { formatRupees } from "@/lib/money";
import { requireStaff } from "@/lib/page-auth";
import { reportAccess } from "@/lib/report-access";
import { CLAIM_GROUPINGS, GROUPING_LABELS, ReportError, loadReport } from "@/lib/reports";
import type { ApproverRow, ClaimGroupRow, DonorImpact, Loaded, ReportName, ReportQuery } from "@/lib/reports";

export const dynamic = "force-dynamic";
export const metadata = { title: "Reports" };

const TABS: { report: ReportName; label: string }[] = [
  { report: "impact", label: tr("Impact") }, { report: "approvers", label: tr("Approvers") }, { report: "claims", label: tr("Claims by category or year") },
];
const rs = (paise: number | null) => (paise === null ? "–" : formatRupees(paise));
const query = (o: Record<string, string | undefined>) => new URLSearchParams(Object.entries(o).filter((e): e is [string, string] => Boolean(e[1]))).toString();

function Impact({ l }: { l: Extract<Loaded, { report: "impact" }> }) {
  const r = l.data;
  return (
    <div className="stack">
      {r.ledger.ties
        ? <Alert kind="success" title={t("Ties to the ledger")}>{t("Every donation, payment to students and bank charge agrees with the ledger, and so does what is left. The bank itself is checked when a statement is imported.")}</Alert>
        : <Alert kind="error" title={t("Does not tie to the ledger")}><ul>{r.ledger.problems.map((p) => { const text = t(p.text, p.vars); return <li key={text}>{text}</li>; })}</ul></Alert>}
      <div className="grid">
        <Stat value={rs(r.totals.period.givenPaise)} label={t("Received in the period")} />
        <Stat value={rs(r.totals.period.toStudentsPaise)} label={t("Paid to students in the period")} />
        <Stat value={String(r.totals.period.students)} label={t("Students helped in the period")} />
        <Stat value={rs(r.totals.unusedPaise)} label={t("Still in the fund")} />
      </div>
      <p className="muted">{t("All money is one pool. For this report each donor's money is matched to what the fund paid out first-in, first-out: the oldest money in pays for the oldest money out. Totals are as of the end of the period; no student is named.")}
        {r.unconfirmedPaise > 0 ? ` ${t("{amount} recorded but not yet confirmed is not counted.", { amount: rs(r.unconfirmedPaise) })}` : null}</p>
      <DataTable<DonorImpact> caption={t("Impact by donor")} rows={r.donors} rowKey={(d) => d.donorPersonId ?? d.name} empty={t("No money has come in yet.")} columns={[
        { header: t("Donor"), cell: (d) => d.name },
        { header: t("Given"), cell: (d) => rs(d.givenPaise) },
        { header: t("To students"), cell: (d) => rs(d.toStudentsPaise) },
        { header: t("Still in the fund"), cell: (d) => rs(d.unusedPaise) },
        { header: t("Students"), cell: (d) => String(d.students) },
        { header: t("Claims"), cell: (d) => String(d.claims) },
        { header: t("Where it went"), cell: (d) => d.byCategory.map((c) => `${c.name} ${rs(c.amountPaise)}`).join(", ") + (d.bankChargesPaise ? `${d.byCategory.length ? ", " : ""}${t("bank charges")} ${rs(d.bankChargesPaise)}` : "") || "–" },
        { header: t("In the period: given / to students"), cell: (d) => `${rs(d.period.givenPaise)} / ${rs(d.period.toStudentsPaise)}` },
      ]} />
    </div>
  );
}

function Approvers({ l }: { l: Extract<Loaded, { report: "approvers" }> }) {
  return (
    <div className="stack">
      <p className="muted">{t("An override is an approval of a claim the fraud checks flagged. The approval rate counts approvals and rejections; information requests are shown apart.")}</p>
      <DataTable<ApproverRow> caption={t("Approver activity")} rows={l.data} rowKey={(r) => r.personId} empty={t("No approvers yet.")} columns={[
        ...(l.own ? [] : [{ header: t("Approver"), cell: (r: ApproverRow) => r.name }, { header: t("Status"), cell: (r: ApproverRow) => r.status ?? t("not an approver now") }]),
        { header: t("Approvals"), cell: (r) => String(r.approvals) },
        { header: t("Rejections"), cell: (r) => String(r.rejections) },
        { header: t("Approval rate"), cell: (r) => (r.approvalRatePercent === null ? "–" : `${r.approvalRatePercent}%`) },
        { header: t("Average approved"), cell: (r) => rs(r.averageApprovedPaise) },
        { header: t("Overrides"), cell: (r) => String(r.overrides) },
        { header: t("Information requests"), cell: (r) => String(r.infoRequests) },
      ]} />
    </div>
  );
}

function Claims({ l }: { l: Extract<Loaded, { report: "claims" }> }) {
  return (
    <div className="stack">
      <p className="muted">{t("Claims submitted in the period. Paid means money reached the student (less anything that came back), as of now. Department comes when student records have one.")}</p>
      <DataTable<ClaimGroupRow> caption={t("Claims")} rows={l.data} rowKey={(r) => r.key} empty={t("No claims were submitted in this period.")} columns={[
        { header: t(GROUPING_LABELS[l.by]), cell: (r) => r.label },
        { header: t("Submitted"), cell: (r) => String(r.submitted) },
        { header: t("Students"), cell: (r) => String(r.students) },
        { header: t("Requested"), cell: (r) => rs(r.requestedPaise) },
        { header: t("Paid"), cell: (r) => `${r.paid} · ${rs(r.paidPaise)}` },
        { header: t("Rejected"), cell: (r) => String(r.rejected) },
        { header: t("Cancelled, expired or returned"), cell: (r) => String(r.closedUnpaid) },
        { header: t("Still open"), cell: (r) => String(r.open) },
      ]} />
    </div>
  );
}

export default async function Reports({ searchParams }: { searchParams: Promise<ReportQuery & { report?: string }> }) {
  const p = await requireStaff();
  const access = reportAccess(p.roles);
  if (!access) notFound();
  const sp = await searchParams;
  const report = access === "own" ? "approvers" : (TABS.find((x) => x.report === sp.report)?.report ?? "impact");
  const q: ReportQuery = { from: sp.from, to: sp.to, month: sp.month, by: sp.by };
  let loaded: Loaded | null = null, problem: string | null = null;
  try {
    loaded = await loadReport(getPool(), p, report, q);
  } catch (e) {
    if (!(e instanceof ReportError)) throw e;
    problem = e.message;
  }
  const csvHref = loaded ? `/api/reports/${report}?${query({ from: loaded.period.fromDate, to: loaded.period.toDate, by: loaded.report === "claims" ? loaded.by : undefined, format: "csv" })}` : null;
  return (
    <AppShell home="/staff" nav={staffNav(p.roles)} roleLabel={roleLabel(p.roles)}>
      <PageHeader title={t("Reports")} subtitle={access === "own" ? t("Your own decisions as an approver.") : t("Impact for donors, approver activity, and claims by category or year. Each can be downloaded as CSV.")} />
      <div className="stack">
        {access === "all" ? (
          <nav className="row" aria-label={t("Reports")}>
            {TABS.map((x) => <a key={x.report} href={`/staff/reports?report=${x.report}`} className={x.report === report ? "btn" : "btn btn-secondary"} aria-current={x.report === report ? "page" : undefined}>{t(x.label)}</a>)}
          </nav>
        ) : null}
        <Card>
          <form method="get" className="row" aria-label={t("Period")}>
            <input type="hidden" name="report" value={report} />
            <div className="field"><label htmlFor="from">{t("From")}</label><input id="from" name="from" type="date" className="input" defaultValue={loaded?.period.fromDate ?? sp.from} /></div>
            <div className="field"><label htmlFor="to">{t("To")}</label><input id="to" name="to" type="date" className="input" defaultValue={loaded?.period.toDate ?? sp.to} /></div>
            {report === "claims" ? (
              <div className="field"><label htmlFor="by">{t("Group by")}</label>
                <select id="by" name="by" className="input" defaultValue={loaded?.report === "claims" ? loaded.by : "category"}>
                  {CLAIM_GROUPINGS.map((g) => <option key={g} value={g}>{t(GROUPING_LABELS[g])}</option>)}
                </select></div>
            ) : null}
            <button className="btn" type="submit" style={{ alignSelf: "end" }}>{t("Show")}</button>
            {csvHref ? <span style={{ alignSelf: "end" }}><DownloadButton href={csvHref} label={t("Download CSV")} filename="report.csv" /></span> : null}
          </form>
        </Card>
        {problem ? <Alert kind="error" title={t("Cannot show this report")}>{problem}</Alert> : null}
        {loaded?.report === "impact" ? <Impact l={loaded} /> : null}
        {loaded?.report === "approvers" ? <Approvers l={loaded} /> : null}
        {loaded?.report === "claims" ? <Claims l={loaded} /> : null}
        {loaded ? <p className="muted">{t("Downloads are recorded in the audit log.")}</p> : null}
      </div>
    </AppShell>
  );
}
