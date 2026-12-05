import { t } from "@/i18n";
import { Card, PageHeader, fmtDate } from "@/components/ui";
import { AppShell, roleLabel, staffNav } from "@/components/shell";
import { RollListImporter } from "@/components/client/admin-tools";
import { getPool } from "@/lib/db";
import { requireStaff } from "@/lib/page-auth";
import { adminSummary } from "@/lib/students-admin";

export const dynamic = "force-dynamic";
export const metadata = { title: "Roll list" };

export default async function RollList() {
  const p = await requireStaff({ roles: ["admin"] });
  const sum = await adminSummary(getPool());
  return (
    <AppShell home="/staff" nav={staffNav(p.roles)} roleLabel={roleLabel(p.roles)}>
      <PageHeader title={t("Roll list")} subtitle={t("The college's list of students. Students on it can sign up without any check by you.")} />
      <div className="stack">
        {sum.lastImport ? <Card title={t("Last import")}><p>{fmtDate(sum.lastImport.at)}</p></Card> : null}
        <Card title={t("Upload a new list")}><RollListImporter /></Card>
      </div>
    </AppShell>
  );
}
