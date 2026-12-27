import { t } from "@/i18n";
import { Badge, DataTable, EmptyState, PageHeader, fmtDate } from "@/components/ui";
import { AppShell, roleLabel, staffNav } from "@/components/shell";
import { getPool } from "@/lib/db";
import { requireStaff } from "@/lib/page-auth";
import { ADVICE, asksOfReviewer } from "@/lib/reviewers";

export const dynamic = "force-dynamic";
export const metadata = { title: "Asked to advise" };

/**
 * A reviewer's start page (requirements v1.1, section 2): the claims a sponsor asked them about. An open question opens
 * the claim (read only) with the advice form; an answered or withdrawn one no longer opens it.
 */
export default async function ReviewerHome() {
  const p = await requireStaff({ roles: ["reviewer"] });
  const asks = await asksOfReviewer(getPool(), p.personId);
  return (
    <AppShell home="/staff/reviewer" nav={staffNav(p.roles)} roleLabel={roleLabel(p.roles)}>
      <PageHeader title={t("Asked to advise")} subtitle={t("Claims a sponsor asked you about. You advise; the approvers and sponsors decide.")} />
      {asks.length === 0 ? <EmptyState title={t("Nothing to advise on now.")} /> : (
        <DataTable caption={t("Questions")} rowKey={(r) => r.id} rows={asks} columns={[
          { header: t("Claim"), cell: (r) => (r.advisedAt || r.withdrawnAt ? r.ref : <a href={`/staff/approver/claims/${r.claimId}`}>{r.ref}</a>) },
          { header: t("Asked"), cell: (r) => <>{fmtDate(r.askedAt)}<br /><span className="muted">{r.question}</span></> },
          { header: t("Your advice"), cell: (r) => (r.advice ? <><Badge tone="ok">{t(ADVICE[r.advice])}</Badge> {fmtDate(r.advisedAt)}</> : r.withdrawnAt ? <span className="muted">{t("Withdrawn by the sponsor")}</span> : <Badge tone="warn">{t("Waiting for you")}</Badge>) },
        ]} />
      )}
    </AppShell>
  );
}
