import { t, tr } from "@/i18n";
import { Badge, Card, DataTable, fmtDate } from "@/components/ui";
import { ApiForm } from "@/components/client/api-form";
import { INCIDENT_KINDS, INCIDENT_TEXT } from "@/lib/incidents";
import type { IncidentKind, IncidentStatus, MyIncident } from "@/lib/incidents";
import { EMERGENCY_NUMBER } from "@/lib/wellbeing";

export const STATUS_WORDS: Record<IncidentStatus, string> = { open: tr("Received"), in_progress: tr("Being looked at"), closed: tr("Closed") };
export const statusTone = (s: IncidentStatus) => (s === "open" ? "warn" : s === "in_progress" ? "info" : "neutral") as "warn" | "info" | "neutral";
export const kindWords = (k: IncidentKind): string => t(INCIDENT_KINDS[k]);

/**
 * Report an incident (requirements v1.1, FR-15), and the person's own reports. The same on the student's and the
 * team's pages: only the owners read reports, and a report is never part of a claim or a decision.
 */
export function IncidentReport({ mine }: { mine: MyIncident[] }) {
  return (
    <div className="stack">
      <Card title={t("What this is for")}>
        <p>{t("Tell the fund's founders about a threat, harassment or abuse, a safety problem, or personal details seen or shared wrongly, by anyone connected with the fund.")}</p>
        <p>{t("Only the founders read it. It is kept apart from claims and does not change any decision. If someone is in danger now, call {emergency} first.", { emergency: EMERGENCY_NUMBER })}</p>
      </Card>
      <Card title={t("Report it")}>
        <ApiForm endpoint="/api/incidents" submitLabel={t("Send privately")} success={t("Sent. The founders have been told.")} fields={[
          { name: "kind", label: t("What kind of problem?"), type: "select", required: true, options: (Object.keys(INCIDENT_KINDS) as IncidentKind[]).map((k) => ({ value: k, label: kindWords(k) })) },
          { name: "report", label: t("What happened"), type: "textarea", required: true, maxLength: INCIDENT_TEXT.reportMax, hint: t("When and where, who was involved, and what was said or done. Only what you are comfortable sharing.") },
        ]} />
      </Card>
      {mine.length > 0 ? (
        <DataTable caption={t("Your reports")} rowKey={(r) => r.id} rows={mine} columns={[
          { header: t("Sent"), cell: (r) => fmtDate(r.createdAt) },
          { header: t("Kind"), cell: (r) => kindWords(r.kind) },
          { header: t("Status"), cell: (r) => <Badge tone={statusTone(r.status)}>{t(STATUS_WORDS[r.status])}</Badge> },
        ]} />
      ) : null}
    </div>
  );
}
