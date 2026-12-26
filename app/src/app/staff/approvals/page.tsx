import { t } from "@/i18n";
import { Alert, Card, EmptyState, PageHeader, fmtDate } from "@/components/ui";
import { AppShell, roleLabel, staffNav } from "@/components/shell";
import { ApproveRequest } from "@/components/client/admin-tools";
import { ActionButton } from "@/components/client/action-button";
import { getPool } from "@/lib/db";
import { requireStaff } from "@/lib/page-auth";
import { listPendingApprovals } from "@/lib/staff-admin";

export const dynamic = "force-dynamic";
export const metadata = { title: "Waiting for you" };

export default async function Approvals() {
  const p = await requireStaff();
  const items = await listPendingApprovals(getPool(), p.personId);
  return (
    <AppShell home="/staff" nav={staffNav(p.roles)} roleLabel={roleLabel(p.roles)}>
      <PageHeader title={t("Waiting for you")} subtitle={t("Some actions need a second person. These were asked for by someone else, and only you or another person with the right role can approve them. While you are the only person with that role, your own requests are here too.")} />
      {items.length === 0 ? <EmptyState title={t("Nothing is waiting for you.")} /> : (
        <div className="stack">
          {items.map((i) => (
            <Card key={i.id} as="article" title={i.description}>
              <p>{i.detail}</p>
              {i.initiatedBy === p.personId ? <Alert kind="info"><p>{t("You asked for this. Nobody else can approve it yet, so you may approve it yourself (one-owner mode). It is recorded as approved alone. If you no longer want it, leave it: it expires after 7 days.")}</p></Alert> : null}
              {i.reason ? <p className="muted">{t("Reason given:")} {i.reason}</p> : null}
              <p className="muted">{t("Asked on {when}", { when: fmtDate(i.initiatedAt) })}</p>
              <div className="row">
                <ApproveRequest id={i.id} kind={i.kind} />
                {i.initiatedBy === p.personId ? null /* one's own request (one-owner mode) cannot be rejected, only approved or left to expire */ : <ActionButton endpoint={`/api/approvals/${i.id}/reject`} label={t("Reject")} variant="secondary" askReason reasonLabel={t("Why are you rejecting it?")} successText={t("Rejected.")} />}
              </div>
            </Card>
          ))}
        </div>
      )}
    </AppShell>
  );
}
