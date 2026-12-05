import { t } from "@/i18n";
import { Badge, DataTable, EmptyState, LinkButton, PageHeader, fmtDate } from "@/components/ui";
import { AppShell } from "@/components/shell";
import { listMyClaims } from "@/lib/claim-form";
import type { ClaimSummary } from "@/lib/claim-form";
import { STATUS_LABELS } from "@/lib/claim-status";
import { getPool } from "@/lib/db";
import { formatRupees } from "@/lib/money";
import { requireStudent } from "@/lib/page-auth";

export const dynamic = "force-dynamic";
export const metadata = { title: "My claims" };

export default async function MyClaims() {
  const p = await requireStudent();
  const claims = await listMyClaims(getPool(), p.personId, 200);
  return (
    <AppShell home="/student" nav={[{ href: "/student", label: t("Home") }, { href: "/student/claims", label: t("My claims") }]} roleLabel={t("Student")}>
      <PageHeader title={t("My claims")} subtitle={t("Every claim you have made, newest first.")} />
      {claims.length === 0 ? <EmptyState title={t("You have not made a claim yet.")}><LinkButton href="/student/claims/new">{t("Start a claim")}</LinkButton></EmptyState> : (
        <DataTable<ClaimSummary> caption={t("My claims")} rows={claims} rowKey={(c) => c.id} columns={[
          { header: t("Reference"), cell: (c) => c.ref },
          { header: t("Category"), cell: (c) => c.category },
          { header: t("Amount"), cell: (c) => (c.amountRequestedPaise === null ? t("no amount yet") : formatRupees(c.amountRequestedPaise)) },
          { header: t("Status"), cell: (c) => <Badge tone={c.status === "draft" ? "warn" : "info"}>{t(STATUS_LABELS[c.status])}</Badge> },
          { header: t("Started"), cell: (c) => fmtDate(c.createdAt) },
          { header: t("Action"), cell: (c) => <LinkButton href={`/student/claims/${c.id}`} variant="secondary">{c.status === "draft" ? t("Continue {ref}", { ref: c.ref }) : t("Open {ref}", { ref: c.ref })}</LinkButton> },
        ]} />
      )}
    </AppShell>
  );
}
