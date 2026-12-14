import { t } from "@/i18n";
import { Badge, Card, EmptyState, PageHeader, fmtDate } from "@/components/ui";
import { AppShell, studentNav } from "@/components/shell";
import { ActionButton } from "@/components/client/action-button";
import { getPool } from "@/lib/db";
import { listInbox, unreadCount } from "@/lib/notifications";
import { requireStudent } from "@/lib/page-auth";

export const dynamic = "force-dynamic";
export const metadata = { title: "Notifications" };

/** Everything the fund told the student in the app (the same messages also go by email), newest first. */
export default async function Notifications() {
  const p = await requireStudent();
  const db = getPool();
  const [items, unread] = await Promise.all([listInbox(db, p.personId, { limit: 100 }), unreadCount(db, p.personId)]);
  return (
    <AppShell home="/student" nav={studentNav()} roleLabel={t("Student")}>
      <PageHeader title={t("Notifications")} subtitle={unread > 0 ? t("{n} not read yet.", { n: unread }) : t("All read.")} />
      {items.length === 0 ? <EmptyState title={t("No notifications yet.")} /> : (
        <ul className="stack" style={{ listStyle: "none", padding: 0 }}>
          {items.map((n) => (
            <li key={n.id}>
              <Card as="article">
                <p className="row" style={{ justifyContent: "space-between" }}>
                  <strong>{n.title}</strong>
                  {n.read ? null : <Badge tone="info">{t("New")}</Badge>}
                </p>
                <p style={{ whiteSpace: "pre-wrap" }}>{n.body}</p>
                <p className="row" style={{ justifyContent: "space-between" }}>
                  <span className="muted">{fmtDate(n.createdAt)}</span>
                  {n.read ? null : <ActionButton endpoint={`/api/notifications/${n.id}/read`} label={t("Mark as read")} variant="ghost" />}
                </p>
              </Card>
            </li>
          ))}
        </ul>
      )}
    </AppShell>
  );
}
