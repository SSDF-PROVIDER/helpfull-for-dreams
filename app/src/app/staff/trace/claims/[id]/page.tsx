import { notFound } from "next/navigation";
import { t } from "@/i18n";
import { Card, DataTable, PageHeader, fmtDate } from "@/components/ui";
import { AppShell, roleLabel, staffNav } from "@/components/shell";
import { STATUS_LABELS } from "@/lib/claim-status";
import { getPool } from "@/lib/db";
import { formatRupees } from "@/lib/money";
import { requireStaff } from "@/lib/page-auth";
import { claimTrace } from "@/lib/trace";
import type { TraceItem } from "@/lib/trace";

export const dynamic = "force-dynamic";
export const metadata = { title: "Claim trace" };

const KIND: Record<TraceItem["kind"], string> = { claim: "Status", assignment: "Assignment", document: "Document", payment: "Payment", return: "Return", ledger: "Ledger" };

export default async function ClaimTracePage({ params }: { params: Promise<{ id: string }> }) {
  const p = await requireStaff({ roles: ["sponsor", "owner"] });
  const { id } = await params;
  const tr = await claimTrace(getPool(), { personId: p.personId, role: p.roles.includes("sponsor") ? "sponsor" : "owner" }, id);
  if (!tr) notFound();
  const c = tr.claim;
  return (
    <AppShell home="/staff" nav={staffNav(p.roles)} roleLabel={roleLabel(p.roles)}>
      <PageHeader title={t("Trace: {ref}", { ref: c.ref })} subtitle={t("Everything that happened to this claim, oldest first.")} />
      <div className="stack">
        <Card title={c.ref}>
          <dl>
            <dt>{t("Student")}</dt><dd>{c.studentName}</dd>
            <dt>{t("Category")}</dt><dd>{c.categoryName} (v{c.categoryVersion}), {c.claimType}</dd>
            <dt>{t("Rules")}</dt><dd>v{c.ruleVersion}</dd>
            <dt>{t("Asked")}</dt><dd>{c.amountRequestedPaise === null ? "-" : formatRupees(c.amountRequestedPaise)}</dd>
            <dt>{t("Approved")}</dt><dd>{c.amountApprovedPaise === null ? "-" : formatRupees(c.amountApprovedPaise)}</dd>
            <dt>{t("Now")}</dt><dd>{STATUS_LABELS[c.status]}</dd>
          </dl>
        </Card>
        <DataTable<TraceItem> caption={t("History")} rows={tr.items} rowKey={(r) => `${r.at.getTime()}-${r.kind}-${r.text}`} empty={t("Nothing recorded yet.")} columns={[
          { header: t("When"), cell: (r) => fmtDate(r.at) },
          { header: t("What"), cell: (r) => <><span className="muted">{t(KIND[r.kind])}</span> {r.text}</> },
          { header: t("Who"), cell: (r) => r.by ?? "-" },
          { header: t("Details"), cell: (r) => (r.detail ? <span className="mono">{r.detail}</span> : "-") },
        ]} />
        <p><a href={`/staff/audit?entity=${c.id}`}>{t("This claim in the audit log")}</a> · <a href="/staff/audit">{t("Check the audit chain")}</a> · <a href="/staff/trace">{t("New search")}</a></p>
      </div>
    </AppShell>
  );
}
