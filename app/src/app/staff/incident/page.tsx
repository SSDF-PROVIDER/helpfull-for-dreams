import { t } from "@/i18n";
import { PageHeader } from "@/components/ui";
import { AppShell, roleLabel, staffNav } from "@/components/shell";
import { IncidentReport } from "@/components/incident-report";
import { getPool } from "@/lib/db";
import { myIncidents } from "@/lib/incidents";
import { requireStaff } from "@/lib/page-auth";

export const dynamic = "force-dynamic";
export const metadata = { title: "Report an incident" };

/** Someone on the team reports an incident (requirements v1.1, FR-15). Owners only read it. */
export default async function StaffIncident() {
  const p = await requireStaff();
  return (
    <AppShell home="/staff" nav={staffNav(p.roles)} roleLabel={roleLabel(p.roles)}>
      <PageHeader title={t("Report an incident")} subtitle={t("Privately, to the fund's owners.")} />
      <IncidentReport mine={await myIncidents(getPool(), p.personId)} />
    </AppShell>
  );
}
