import { t } from "@/i18n";
import { Alert, Badge, Card, EmptyState, LinkButton, PageHeader, fmtDate } from "@/components/ui";
import { AppShell } from "@/components/shell";
import { ActionButton } from "@/components/client/action-button";
import { periodPhrase } from "@/components/category-fields";
import { blocksFor } from "@/lib/claim-checks";
import { listBillsDue, listMyClaims } from "@/lib/claim-form";
import { emergencyStillOpen, loadWizardContext } from "@/lib/claim-form-view";
import { STATUS_LABELS } from "@/lib/claim-status";
import { getPool } from "@/lib/db";
import { formatRupees } from "@/lib/money";
import { studentClaimState } from "@/lib/lifecycle";
import { listInbox, unreadCount } from "@/lib/notifications";
import { requireStudent } from "@/lib/page-auth";
import { lastDayBefore } from "@/lib/time";

export const dynamic = "force-dynamic";
export const metadata = { title: "My account" };

export default async function StudentHome() {
  const p = await requireStudent();
  const db = getPool();
  const ctx = await loadWizardContext(db, p.personId);
  const state = await studentClaimState(db, p.personId);
  const blocks = blocksFor(ctx.facts); // what blocks every claim (what blocks only one kind is shown on the form)
  const inbox = await listInbox(db, p.personId, { limit: 20 });
  const unread = await unreadCount(db, p.personId);
  const claims = await listMyClaims(db, p.personId, 10);
  const billsDue = await listBillsDue(db, p.personId);
  return (
    <AppShell home="/student" nav={[{ href: "/student", label: t("Home") }, { href: "/student/claims", label: t("My claims") }]} roleLabel={t("Student")}>
      <PageHeader title={t("My account")} />
      <div className="stack">
        {blocks.length === 0
          ? <Alert kind="success" title={t("You can make claims.")}><p>{state.status === "graduated" ? t("You have graduated. You can still claim until the academic year ending {year}.", { year: state.claimsUntilAcademicYearEnd ?? "" }) : t("Choose a category below to start a claim.")}</p></Alert>
          : blocks.map((b) => (
            <Alert key={b.code} kind="warning" title={b.code === "not_eligible" ? t("You cannot start a new claim.") : b.message}>
              {b.code === "not_eligible" ? <p>{b.message}</p> : emergencyStillOpen(blocks, ctx.categories) ? <p>{t("An emergency claim can still be made.")}</p> : null}
              {b.action ? <p><LinkButton href={b.action.href}>{t(b.action.label)}</LinkButton></p> : null}
            </Alert>
          ))}
        {state.eligible ? (
          <Card title={t("Start a claim")}>
            {ctx.categories.length === 0 ? <EmptyState title={t("Claims are not open yet.")} /> : (
              <ul className="stack" style={{ listStyle: "none", padding: 0 }}>
                {ctx.categories.map((c, n) => (
                  <li key={c.categoryId} className="row">
                    <span><strong>{c.name}</strong> <span className="muted">{t("Up to {max} {period}", { max: formatRupees(c.maxPaise), period: periodPhrase(c.supportPeriod) })}{ctx.wizardCategories[n]!.leftText ? ` · ${ctx.wizardCategories[n]!.leftText}` : ""}</span></span>
                    <LinkButton href={`/student/claims/new?category=${c.categoryId}`} variant="secondary">{t("Claim for {name}", { name: c.name })}</LinkButton>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        ) : null}
        {billsDue.length > 0 ? (
          <Card title={t("Bills due")}>
            <ul className="stack" style={{ listStyle: "none", padding: 0 }}>
              {billsDue.map((b) => (
                <li key={b.id} className="row">
                  <span><strong>{b.ref}</strong> · {b.category} · {b.amountPaise === null ? "" : formatRupees(b.amountPaise)} {b.overdue ? <Badge tone="danger">{t("Overdue")}</Badge> : <Badge tone="warn">{t("Bill due")}</Badge>}{b.dueAt ? <span className="muted"> · {t("by {date}", { date: lastDayBefore(b.dueAt) })}</span> : null}</span>
                  <LinkButton href={`/student/claims/${b.id}`} variant="secondary">{t("Open {ref}", { ref: b.ref })}</LinkButton>
                </li>
              ))}
            </ul>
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
          <p><LinkButton href="/student/claims" variant="ghost">{t("See all my claims")}</LinkButton></p>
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
