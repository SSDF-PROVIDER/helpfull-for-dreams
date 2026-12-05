import { t } from "@/i18n";
import { Alert, Badge, Card, EmptyState, PageHeader, fmtDate } from "@/components/ui";
import { AppShell } from "@/components/shell";
import { ActionButton } from "@/components/client/action-button";
import { getPool } from "@/lib/db";
import { studentClaimState } from "@/lib/lifecycle";
import { listInbox, unreadCount } from "@/lib/notifications";
import { requireStudent } from "@/lib/page-auth";

export const dynamic = "force-dynamic";
export const metadata = { title: "My account" };

export default async function StudentHome() {
  const p = await requireStudent();
  const db = getPool();
  const state = await studentClaimState(db, p.personId);
  const inbox = await listInbox(db, p.personId, { limit: 20 });
  const unread = await unreadCount(db, p.personId);
  return (
    <AppShell home="/student" nav={[{ href: "/student", label: t("Home") }]} roleLabel={t("Student")}>
      <PageHeader title={t("My account")} />
      <div className="stack">
        {state.eligible
          ? <Alert kind="success" title={t("You can make claims.")}><p>{state.status === "graduated" ? t("You have graduated. You can still claim until the academic year ending {year}.", { year: state.claimsUntilAcademicYearEnd ?? "" }) : t("Claims will open here soon.")}</p></Alert>
          : <Alert kind="warning" title={t("You cannot start a new claim.")}><p>{state.reason}</p></Alert>}
        <Card title={t("Messages")}>
          {inbox.length === 0 ? <EmptyState title={t("No messages yet.")} /> : (
            <ul className="stack" style={{ listStyle: "none", padding: 0 }}>
              {inbox.map((m) => (
                <li key={m.id} className="card">
                  <p><strong>{m.title}</strong> {m.read ? null : <Badge tone="info">{t("New")}</Badge>}</p>
                  <p>{m.body}</p>
                  <p className="muted">{fmtDate(m.createdAt)}</p>
                  {m.read ? null : <ActionButton endpoint={`/api/notifications/${m.id}/read`} label={t("Mark as read")} variant="secondary" />}
                </li>
              ))}
            </ul>
          )}
          <p className="muted">{unread > 0 ? t("{n} unread", { n: unread }) : ""}</p>
        </Card>
      </div>
    </AppShell>
  );
}
