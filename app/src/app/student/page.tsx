import { t } from "@/i18n";
import { Alert, Badge, Card, EmptyState, LinkButton, PageHeader, fmtDate } from "@/components/ui";
import { AppShell } from "@/components/shell";
import { ActionButton } from "@/components/client/action-button";
import { periodPhrase } from "@/components/category-fields";
import { listCategories } from "@/lib/categories";
import { listMyClaims } from "@/lib/claim-form";
import { STATUS_LABELS } from "@/lib/claim-status";
import { getPool } from "@/lib/db";
import { formatRupees } from "@/lib/money";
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
  const categories = state.eligible ? await listCategories(db) : [];
  const claims = await listMyClaims(db, p.personId);
  return (
    <AppShell home="/student" nav={[{ href: "/student", label: t("Home") }]} roleLabel={t("Student")}>
      <PageHeader title={t("My account")} />
      <div className="stack">
        {state.eligible
          ? <Alert kind="success" title={t("You can make claims.")}><p>{state.status === "graduated" ? t("You have graduated. You can still claim until the academic year ending {year}.", { year: state.claimsUntilAcademicYearEnd ?? "" }) : t("Choose a category below to start a claim.")}</p></Alert>
          : <Alert kind="warning" title={t("You cannot start a new claim.")}><p>{state.reason}</p></Alert>}
        {state.eligible ? (
          <Card title={t("Start a claim")}>
            {categories.length === 0 ? <EmptyState title={t("Claims are not open yet.")} /> : (
              <ul className="stack" style={{ listStyle: "none", padding: 0 }}>
                {categories.map((c) => (
                  <li key={c.categoryId} className="row">
                    <span><strong>{c.name}</strong> <span className="muted">{t("Up to {max} {period}", { max: formatRupees(c.maxPaise), period: periodPhrase(c.supportPeriod) })}</span></span>
                    <LinkButton href={`/student/claims/new?category=${c.categoryId}`} variant="secondary">{t("Claim for {name}", { name: c.name })}</LinkButton>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        ) : null}
        <Card title={t("My claims")}>
          {claims.length === 0 ? <EmptyState title={t("You have not made a claim yet.")} /> : (
            <ul className="stack" style={{ listStyle: "none", padding: 0 }}>
              {claims.map((c) => (
                <li key={c.id} className="row">
                  <span><strong>{c.ref}</strong> · {c.category} · {c.amountRequestedPaise === null ? t("no amount yet") : formatRupees(c.amountRequestedPaise)} <Badge tone={c.status === "draft" ? "warn" : "info"}>{t(STATUS_LABELS[c.status])}</Badge></span>
                  <LinkButton href={`/student/claims/${c.id}`} variant="secondary">{c.status === "draft" ? t("Continue {ref}", { ref: c.ref }) : t("Open {ref}", { ref: c.ref })}</LinkButton>
                </li>
              ))}
            </ul>
          )}
        </Card>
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
