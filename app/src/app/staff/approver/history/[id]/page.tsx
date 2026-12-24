import { notFound } from "next/navigation";
import { t } from "@/i18n";
import { Card, DataTable, LinkButton, PageHeader, fmtDate } from "@/components/ui";
import { AppShell, roleLabel, staffNav } from "@/components/shell";
import { ClaimRequestCard, rupeesOrDash } from "@/components/claim-views";
import { approverPastClaim } from "@/lib/claim-lists";
import { getClaim, isClaimId } from "@/lib/claims";
import { STATUS_LABELS } from "@/lib/claim-status";
import { getPool } from "@/lib/db";
import { requireStaff } from "@/lib/page-auth";
import { accessOf } from "@/lib/review";

export const dynamic = "force-dynamic";
export const metadata = { title: "A claim you handled" };

export default async function PastClaim({ params }: { params: Promise<{ id: string }> }) {
  const p = await requireStaff({ roles: ["approver"] });
  const { id } = await params;
  if (!isClaimId(id)) notFound();
  const v = await approverPastClaim(getPool(), { personId: p.personId, claimId: id });
  if (!v) notFound();
  const c = v.claim;
  // Still theirs to act on: the review page has the decision.
  const claim = await getClaim(getPool(), id);
  const canAct = claim !== null && (await accessOf(getPool(), claim, p)) !== null;
  return (
    <AppShell home="/staff" nav={staffNav(p.roles)} roleLabel={roleLabel(p.roles)}>
      <PageHeader title={`${c.ref}: ${rupeesOrDash(c.amountRequestedPaise)}`} subtitle={`${c.categoryName} - ${t(c.claimType)} - ${t(STATUS_LABELS[c.status])}`} />
      <div className="stack">
        {canAct ? <p><LinkButton href={`/staff/approver/claims/${c.id}`}>{t("Open the review page")}</LinkButton></p> : null}
        <div className="grid">
          <ClaimRequestCard request={v.request} />
          <Card title={t("Amounts")}>
            <dl>
              <dt>{t("Asked")}</dt><dd>{rupeesOrDash(c.amountRequestedPaise)}</dd>
              <dt>{t("Approved")}</dt><dd>{rupeesOrDash(c.amountApprovedPaise)}</dd>
              <dt>{t("Submitted")}</dt><dd>{fmtDate(c.submittedAt)}</dd>
            </dl>
          </Card>
        </div>
        <DataTable caption={t("What happened")} rowKey={(r) => `${r.at.getTime()}-${r.text}`} rows={v.timeline} empty={t("Nothing recorded yet.")} columns={[
          { header: t("When"), cell: (r) => fmtDate(r.at) },
          { header: t("What"), cell: (r) => r.text },
          { header: t("By"), cell: (r) => t(r.by) },
          { header: t("Note"), cell: (r) => r.reason ?? "-" },
        ]} />
        <p><a href="/staff/approver/history">{t("All my claims")}</a></p>
      </div>
    </AppShell>
  );
}
