import { t } from "@/i18n";
import { Badge, DataTable, PageHeader, fmtDate } from "@/components/ui";
import { AppShell, roleLabel, staffNav } from "@/components/shell";
import { STATUS_LABELS } from "@/lib/claim-status";
import { getPool } from "@/lib/db";
import { formatRupees } from "@/lib/money";
import { requireStaff } from "@/lib/page-auth";
import { proofsToReview, sponsorQueue, withApprovers } from "@/lib/review";
import type { WithApprover } from "@/lib/review";

export const dynamic = "force-dynamic";
export const metadata = { title: "Claims to decide" };

export default async function SponsorClaims() {
  const p = await requireStaff({ roles: ["sponsor"] });
  const rows = await sponsorQueue(getPool(), p.personId);
  const proofs = await proofsToReview(getPool());
  const approvers = await withApprovers(getPool());
  return (
    <AppShell home="/staff" nav={staffNav(p.roles)} roleLabel={roleLabel(p.roles)}>
      <PageHeader title={t("Claims to decide")} subtitle={t("Course claims, which only sponsors decide; claims no approver could take; and second approvals no approver holds. Your approval of a course claim needs a second sponsor only above the second-approval amount; your approval of any other claim here always needs a second person.")} />
      <DataTable caption={t("Waiting for a sponsor")} rowKey={(r) => r.id} rows={rows} empty={t("Nothing is waiting for a sponsor.")} columns={[
        { header: t("Claim"), cell: (r) => <a href={`/staff/approver/claims/${r.id}`}>{r.ref}</a> },
        { header: t("Category"), cell: (r) => <>{r.categoryName} {r.emergency ? <Badge tone="danger">{t("Emergency")}</Badge> : null} {r.course ? <Badge tone="info">{t("Course")}</Badge> : null}</> },
        { header: t("Amount"), cell: (r) => (r.amountPaise === null ? "-" : formatRupees(r.amountPaise)) },
        { header: t("Status"), cell: (r) => t(STATUS_LABELS[r.status]) },
        { header: t("Submitted"), cell: (r) => fmtDate(r.submittedAt) },
      ]} />
      <div style={{ marginTop: "1rem" }}>
        <DataTable caption={t("Course completion proofs to review")} rowKey={(r) => r.id} rows={proofs} empty={t("No completion proof is waiting.")} columns={[
          { header: t("Claim"), cell: (r) => <a href={`/staff/approver/claims/${r.id}`}>{r.ref}</a> },
          { header: t("Category"), cell: (r) => r.categoryName },
          { header: t("Amount"), cell: (r) => (r.amountPaise === null ? "-" : formatRupees(r.amountPaise)) },
          { header: t("Sent"), cell: (r) => fmtDate(r.since) },
        ]} />
      </div>
      <div style={{ marginTop: "1rem" }}>
        <p className="muted">{t("Read only: these are the approvers' to decide. Open one to see what was asked and everything that happened to it.")}</p>
        <DataTable<WithApprover> caption={t("Waiting for approvers")} rowKey={(r) => r.id} rows={approvers} empty={t("Nothing is waiting for an approver.")} columns={[
          { header: t("Claim"), cell: (r) => <a href={`/staff/trace/claims/${r.id}`}>{r.ref}</a> },
          { header: t("Category"), cell: (r) => <>{r.categoryName} {r.emergency ? <Badge tone="danger">{t("Emergency")}</Badge> : null}</> },
          { header: t("Amount"), cell: (r) => (r.amountPaise === null ? "-" : formatRupees(r.amountPaise)) },
          { header: t("Status"), cell: (r) => t(STATUS_LABELS[r.status]) },
          { header: t("With"), cell: (r) => r.approverName ?? (r.heldUntil ? t("Review day {date}", { date: r.heldUntil }) : t("Waiting for a free approver")) },
          { header: t("Submitted"), cell: (r) => fmtDate(r.submittedAt) },
        ]} />
      </div>
    </AppShell>
  );
}
