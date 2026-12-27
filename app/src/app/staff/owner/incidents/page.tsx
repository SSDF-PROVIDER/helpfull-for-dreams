import { t } from "@/i18n";
import { Alert, Badge, Card, EmptyState, PageHeader, fmtDate } from "@/components/ui";
import { AppShell, roleLabel, staffNav } from "@/components/shell";
import { ApiForm } from "@/components/client/api-form";
import { STATUS_WORDS, kindWords, statusTone } from "@/components/incident-report";
import { getPool } from "@/lib/db";
import { INCIDENT_TEXT, listIncidents } from "@/lib/incidents";
import { requireStaff } from "@/lib/page-auth";
import { EMERGENCY_NUMBER } from "@/lib/wellbeing";

export const dynamic = "force-dynamic";
export const metadata = { title: "Incidents" };

/** Owners only (requirements v1.1, FR-15): incident reports and what was done about them. Opening this page is recorded. */
export default async function Incidents() {
  const p = await requireStaff({ roles: ["owner"] });
  const incidents = await listIncidents(getPool(), p.personId);
  return (
    <AppShell home="/staff" nav={staffNav(p.roles)} roleLabel={roleLabel(p.roles)}>
      <PageHeader title={t("Incidents")} subtitle={t("Threats, harassment, safety and privacy problems reported to the fund. Only owners see this page.")} />
      <Alert kind="info" title={t("How to respond")}>
        <ul>
          <li>{t("If anyone may be in danger, call {emergency} at once.", { emergency: EMERGENCY_NUMBER })}</li>
          <li>{t("Respond in proportion: listen to everyone involved, and write down what you did, not opinions.")}</li>
          <li>{t("Keep it apart from claims: a report never changes a funding decision by itself.")}</li>
        </ul>
      </Alert>
      {incidents.length === 0 ? <EmptyState title={t("No incidents.")} /> : (
        <div className="stack">
          {incidents.map((x) => (
            <Card key={x.id} as="article" title={`${kindWords(x.kind)} · ${fmtDate(x.createdAt)}`}>
              <p className="row"><Badge tone={statusTone(x.status)}>{t(STATUS_WORDS[x.status])}</Badge> <span className="muted">{t("from a {who}", { who: x.reporterRole === "student" ? t("student") : t("team member") })}{x.reporterName ? `: ${x.reporterName}` : ""}{x.reporterEmail ? ` (${x.reporterEmail})` : ""}</span></p>
              {x.report === null ? <p className="muted">{t("This report can no longer be read: the reporter's data was erased.")}</p> : <p style={{ whiteSpace: "pre-wrap" }}>{x.report}</p>}
              {x.notes.length > 0 ? <ol className="stack">{x.notes.map((n, i) => <li key={i}><span className="muted">{fmtDate(n.at)} · {n.by}{n.statusTo ? ` · ${t(STATUS_WORDS[n.statusTo])}` : ""}:</span> {n.note ?? t("(unreadable)")}</li>)}</ol> : null}
              {x.status !== "closed" ? (
                <details className="more">
                  <summary>{t("Record what was done")}</summary>
                  <ApiForm endpoint={`/api/owner/incidents/${x.id}`} submitLabel={t("Save")} success={t("Saved.")} fields={[
                    { name: "note", label: t("What was done"), type: "textarea", required: true, maxLength: INCIDENT_TEXT.noteMax },
                    { name: "statusTo", label: t("And now it is"), type: "select", defaultValue: "", sendEmpty: true, options: [
                      { value: "", label: t("Unchanged") },
                      ...(x.status === "open" ? [{ value: "in_progress", label: t(STATUS_WORDS.in_progress) }] : []),
                      { value: "closed", label: t(STATUS_WORDS.closed) },
                    ] },
                  ]} />
                </details>
              ) : null}
            </Card>
          ))}
        </div>
      )}
    </AppShell>
  );
}
