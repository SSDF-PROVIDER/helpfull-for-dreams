import { t, tr } from "@/i18n";
import { Card, PageHeader } from "@/components/ui";
import { AppShell, roleLabel, staffNav } from "@/components/shell";
import { ApiForm } from "@/components/client/api-form";
import { getPool } from "@/lib/db";
import { requireStaff } from "@/lib/page-auth";
import { currentRuleSet } from "@/lib/settings";

export const dynamic = "force-dynamic";
export const metadata = { title: "Global settings" };

const MONTHS = [tr("January"), tr("February"), tr("March"), tr("April"), tr("May"), tr("June"), tr("July"), tr("August"), tr("September"), tr("October"), tr("November"), tr("December")];

export default async function GlobalSettings() {
  const p = await requireStaff({ roles: ["owner"] });
  const rules = await currentRuleSet(getPool());
  const month = rules.values.academic_year_start_month;
  return (
    <AppShell home="/staff" nav={staffNav(p.roles)} roleLabel={roleLabel(p.roles)}>
      <PageHeader title={t("Global settings")} subtitle={t("A change needs a second owner to approve it, and applies from then on.")} />
      <Card title={t("When the academic year starts")}>
        <p>{t("Now: {month}. On the first of this month allowances reset and students whose last year just ended graduate.", { month: t(MONTHS[month - 1]!) })}</p>
        <ApiForm endpoint="/api/owner/settings" submitLabel={t("Ask for approval")} success={t("Sent. A second owner now has to approve it. If you are the only owner, approve it yourself under Waiting for you.")} nest={{ changes: ["academic_year_start_month"] }} fields={[
          { name: "academic_year_start_month", label: t("New start month"), type: "select", numeric: true, required: true, defaultValue: String(month), options: MONTHS.map((m, i) => ({ value: String(i + 1), label: t(m) })) },
          { name: "reason", label: t("Why is it changing?"), type: "textarea", required: true, maxLength: 500 },
        ]} />
      </Card>
    </AppShell>
  );
}
