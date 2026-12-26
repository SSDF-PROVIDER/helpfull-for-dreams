import { t } from "@/i18n";
import { Badge, Card, DataTable, PageHeader, fmtDate } from "@/components/ui";
import { AppShell, roleLabel, staffNav } from "@/components/shell";
import { ApiForm } from "@/components/client/api-form";
import { listApprovers } from "@/lib/approvers";
import { getPool } from "@/lib/db";
import { formatRupees } from "@/lib/money";
import { requireStaff } from "@/lib/page-auth";

export const dynamic = "force-dynamic";
export const metadata = { title: "Approvers" };

const TONE = { active: "ok", paused: "warn", deactivated: "neutral" } as const;

/** Every approver with their limits, queue and today's approvals; a new approver needs a second sponsor before the invite goes out. */
export default async function Approvers() {
  const p = await requireStaff({ roles: ["sponsor"] });
  const approvers = await listApprovers(getPool());
  return (
    <AppShell home="/staff" nav={staffNav(p.roles)} roleLabel={roleLabel(p.roles)}>
      <PageHeader title={t("Approvers")} subtitle={t("The people who review claims. Narrowing a limit applies at once; widening one, adding or removing an approver needs a second sponsor.")} />
      <div className="stack">
        <DataTable caption={t("Approvers")} rowKey={(a) => a.personId} rows={approvers} empty={t("No approvers yet.")} columns={[
          { header: t("Name"), cell: (a) => <a href={`/staff/sponsor/approvers/${a.personId}`}>{a.name ?? t("(no name)")}</a> },
          { header: t("Status"), cell: (a) => <><Badge tone={TONE[a.status]}>{t(a.status)}</Badge>{a.agreementAcceptedAt ? null : <> <Badge tone="warn">{t("Agreement not accepted")}</Badge></>}</> },
          { header: t("Limit per claim"), cell: (a) => formatRupees(a.limitPaise) },
          { header: t("Today"), cell: (a) => `${formatRupees(a.approvedTodayPaise)} / ${formatRupees(a.dailyCapPaise)}` },
          { header: t("Open claims"), cell: (a) => a.openClaims },
          { header: t("Health claims"), cell: (a) => (a.healthCleared ? t("Yes") : t("No")) },
          { header: t("Term until"), cell: (a) => fmtDate(a.termUntil) },
        ]} />
        <Card title={t("Add an approver")}>
          <ApiForm endpoint="/api/sponsor/approvers" submitLabel={t("Ask for approval")} success={t("Sent. When a second sponsor approves, the invite is emailed. If you are the only sponsor, approve it yourself under Waiting for you.")} fields={[
            { name: "name", label: t("Full name"), required: true, maxLength: 120 },
            { name: "email", label: t("Email"), type: "email", required: true, maxLength: 200 },
            { name: "limitPaise", label: t("Largest claim they may approve (₹)"), type: "number", rupees: true, required: true },
            { name: "dailyCapPaise", label: t("Most they may approve in a day (₹)"), type: "number", rupees: true, hint: t("Optional. The fund's default applies if empty.") },
            { name: "healthCleared", label: t("May see health claims"), type: "checkbox" },
          ]} />
        </Card>
      </div>
    </AppShell>
  );
}
