import { t } from "@/i18n";
import { PageHeader } from "@/components/ui";
import { AppShell, roleLabel, staffNav } from "@/components/shell";
import { ClaimTable } from "@/components/claim-views";
import { approverHistory } from "@/lib/claim-lists";
import { getPool } from "@/lib/db";
import { requireStaff } from "@/lib/page-auth";

export const dynamic = "force-dynamic";
export const metadata = { title: "All my claims" };

export default async function ApproverHistory() {
  const p = await requireStaff({ roles: ["approver"] });
  const rows = await approverHistory(getPool(), p.personId);
  return (
    <AppShell home="/staff" nav={staffNav(p.roles)} roleLabel={roleLabel(p.roles)}>
      <PageHeader title={t("All my claims")} subtitle={t("Every claim you were given or decided, open and finished, newest first.")} />
      <ClaimTable caption={t("Claims you handled")} rows={rows} href={(r) => `/staff/approver/history/${r.id}`} empty={t("You have not handled any claims yet.")} />
    </AppShell>
  );
}
