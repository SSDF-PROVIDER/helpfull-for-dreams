import { t } from "@/i18n";
import { PageHeader } from "@/components/ui";
import { AppShell, studentNav } from "@/components/shell";
import { IncidentReport } from "@/components/incident-report";
import { getPool } from "@/lib/db";
import { myIncidents } from "@/lib/incidents";
import { requireStudent } from "@/lib/page-auth";

export const dynamic = "force-dynamic";
export const metadata = { title: "Report a problem" };

/** A student reports a threat, harassment, a safety or a privacy problem (requirements v1.1, FR-15). Owners only read it. */
export default async function StudentIncident() {
  const p = await requireStudent();
  return (
    <AppShell home="/student" nav={studentNav()} roleLabel={t("Student")}>
      <PageHeader title={t("Report a problem")} subtitle={t("Privately, to the fund's founders.")} />
      <IncidentReport mine={await myIncidents(getPool(), p.personId)} />
    </AppShell>
  );
}
