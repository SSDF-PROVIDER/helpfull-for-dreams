import { t } from "@/i18n";
import { Alert, Badge, Card, EmptyState, PageHeader, fmtDate } from "@/components/ui";
import { AppShell, roleLabel, staffNav } from "@/components/shell";
import { ActionButton } from "@/components/client/action-button";
import { getPool } from "@/lib/db";
import { requireStaff } from "@/lib/page-auth";
import { EMERGENCY_NUMBER, HELP_NOW, listSupportRequests } from "@/lib/wellbeing";

export const dynamic = "force-dynamic";
export const metadata = { title: "Well-being requests" };

const CONTACT: Record<string, string> = { phone: "a phone call", email: "an email", either: "a call or an email" };

/** Owners only (requirements v1.1, section 7): students who asked to be contacted. Opening this page is recorded. */
export default async function WellbeingRequests() {
  const p = await requireStaff({ roles: ["owner"] });
  const requests = await listSupportRequests(getPool(), p.personId);
  return (
    <AppShell home="/staff" nav={staffNav(p.roles)} roleLabel={roleLabel(p.roles)}>
      <PageHeader title={t("Well-being requests")} subtitle={t("Students who asked for someone to contact them. Only owners see this page.")} />
      <Alert kind="info" title={t("How to respond")}>
        <ul>
          <li>{t("Contact the student the way they asked, soon. Listen; do not diagnose or treat.")}</li>
          <li>{t("Point them to professional help: {lines}. If there is any risk to life, call {emergency} at once.", { lines: HELP_NOW.map((h) => h.phone).join(", "), emergency: EMERGENCY_NUMBER })}</li>
          <li>{t("Keep it apart from their claims: a request never changes a decision. Write down nothing about what was said.")}</li>
        </ul>
      </Alert>
      {requests.length === 0 ? <EmptyState title={t("No requests.")} /> : (
        <div className="cols-2">
          {requests.map((r) => (
            <Card key={r.id} as="article">
              <p className="row"><Badge tone={r.status === "open" ? "warn" : r.status === "contacted" ? "info" : "neutral"}>{t(r.status)}</Badge> <span className="muted">{fmtDate(r.createdAt)}</span></p>
              {r.message === null ? <p className="muted">{t("This request can no longer be read: the student's data was erased.")}</p> : (
                <>
                  <p><strong>{r.name ?? "?"}</strong> {t("would like {how}", { how: t(CONTACT[r.contactBy]!) })}</p>
                  <p className="mono">{r.mobile ?? "-"} · {r.email ?? "-"}</p>
                  {r.message ? <p style={{ whiteSpace: "pre-wrap" }}>{r.message}</p> : <p className="muted">{t("No message: they asked to be contacted.")}</p>}
                </>
              )}
              <div className="row">
                {r.status === "open" ? <ActionButton endpoint={`/api/owner/wellbeing/${r.id}`} body={{ status: "contacted" }} label={t("I contacted them")} successText={t("Marked contacted.")} /> : null}
                {r.status !== "closed" ? <ActionButton endpoint={`/api/owner/wellbeing/${r.id}`} body={{ status: "closed" }} label={t("Close")} variant="secondary" successText={t("Closed.")} /> : null}
              </div>
            </Card>
          ))}
        </div>
      )}
    </AppShell>
  );
}
