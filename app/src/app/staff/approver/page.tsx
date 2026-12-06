import { t } from "@/i18n";
import { Badge, DataTable, PageHeader, Stat, fmtDate } from "@/components/ui";
import { AppShell, roleLabel, staffNav } from "@/components/shell";
import { STATUS_LABELS } from "@/lib/claim-status";
import { getPool } from "@/lib/db";
import { formatRupees } from "@/lib/money";
import { requireStaff } from "@/lib/page-auth";
import { approverPostChecks } from "@/lib/post-checks";
import { approverDashboard } from "@/lib/review";

export const dynamic = "force-dynamic";
export const metadata = { title: "My claims" };

export default async function ApproverDashboard() {
  const p = await requireStaff({ roles: ["approver"] });
  const d = await approverDashboard(getPool(), p.personId);
  const checks = await approverPostChecks(getPool(), p.personId);
  return (
    <AppShell home="/staff" nav={staffNav(p.roles)} roleLabel={roleLabel(p.roles)}>
      <PageHeader title={t("My claims")} subtitle={d.status === "active" ? t("Claims assigned to you, Emergencies first.") : t("You are paused. New claims are not given to you.")} />
      <div className="grid">
        <Stat value={d.emergency} label={t("Emergency")} />
        <Stat value={d.queue} label={t("my queue")} />
        <Stat value={d.secondApprovals} label={t("second approvals")} />
        <Stat value={d.bills} label={t("bills to verify")} />
        <Stat value={d.appeals} label={t("appeals")} />
        <Stat value={`${formatRupees(d.approvedTodayPaise)} / ${formatRupees(d.dailyCapPaise)}`} label={t("approved today, against your daily cap")} />
      </div>
      <div style={{ marginTop: "1rem" }}>
        <DataTable caption={t("Assigned to you")} rowKey={(r) => r.id} rows={d.items} empty={t("Nothing is waiting for you.")} columns={[
          { header: t("Claim"), cell: (r) => r.status === "bill_submitted" ? r.ref : <a href={`/staff/approver/claims/${r.id}`}>{r.ref}</a> },
          { header: t("Category"), cell: (r) => <>{r.categoryName} {r.emergency ? <Badge tone="danger">{t("Emergency")}</Badge> : null} {r.health ? <Badge tone="info">{t("Health")}</Badge> : null}</> },
          { header: t("Amount"), cell: (r) => (r.amountPaise === null ? "-" : formatRupees(r.amountPaise)) },
          { header: t("Status"), cell: (r) => t(STATUS_LABELS[r.status]) },
          { header: t("Decide by"), cell: (r) => fmtDate(r.dueAt) },
        ]} />
      </div>
      <div style={{ marginTop: "1rem" }}>
        <DataTable caption={t("Post-checks: automatic approvals to check")} rowKey={(r) => r.claimId} rows={checks} empty={t("No post-checks for you.")} columns={[
          { header: t("Claim"), cell: (r) => <a href={`/staff/approver/claims/${r.claimId}`}>{r.ref}</a> },
          { header: t("Category"), cell: (r) => <>{r.categoryName} {r.health ? <Badge tone="info">{t("Health")}</Badge> : null}</> },
          { header: t("Amount"), cell: (r) => (r.amountPaise === null ? "-" : formatRupees(r.amountPaise)) },
          { header: t("Chosen"), cell: (r) => fmtDate(r.selectedAt) },
        ]} />
      </div>
    </AppShell>
  );
}
