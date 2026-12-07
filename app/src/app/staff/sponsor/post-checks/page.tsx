import { t } from "@/i18n";
import { Card, DataTable, PageHeader, fmtDate } from "@/components/ui";
import { AppShell, roleLabel, staffNav } from "@/components/shell";
import { ApiForm } from "@/components/client/api-form";
import { getPool } from "@/lib/db";
import { formatRupees } from "@/lib/money";
import { requireStaff } from "@/lib/page-auth";
import { RECOVERY_WORDS, sponsorPostChecks } from "@/lib/post-checks";

export const dynamic = "force-dynamic";
export const metadata = { title: "Post-checks" };

export default async function SponsorPostChecks() {
  const p = await requireStaff({ roles: ["sponsor"] });
  const { toCheck, toDecide } = await sponsorPostChecks(getPool());
  return (
    <AppShell home="/staff" nav={staffNav(p.roles)} roleLabel={roleLabel(p.roles)}>
      <PageHeader title={t("Post-checks")} subtitle={t("A share of automatic approvals is checked by a person afterwards. A failed one flags the student; you decide what to recover.")} />
      <DataTable caption={t("No approver can check these: you may")} rowKey={(r) => r.claimId} rows={toCheck} empty={t("None waiting.")} columns={[
        { header: t("Claim"), cell: (r) => <a href={`/staff/approver/claims/${r.claimId}`}>{r.ref}</a> },
        { header: t("Category"), cell: (r) => r.categoryName },
        { header: t("Amount"), cell: (r) => (r.amountPaise === null ? "-" : formatRupees(r.amountPaise)) },
        { header: t("Chosen"), cell: (r) => fmtDate(r.selectedAt) },
      ]} />
      <h2 style={{ marginTop: "1.5rem" }}>{t("Failed: decide what to recover")}</h2>
      {toDecide.length === 0 ? <p className="muted">{t("Nothing to decide.")}</p> : (
        <div className="stack">
          {toDecide.map((r) => (
            <Card key={r.claimId} title={`${r.ref}: ${r.amountPaise === null ? "-" : formatRupees(r.amountPaise)}`}>
              <p>{t("What was wrong")}: {r.note}</p>
              <p className="muted">{r.categoryName} - {t("checked")} {fmtDate(r.checkedAt)} - {t("paid and not yet recovered")}: {formatRupees(r.paidPaise)}</p>
              <ApiForm endpoint={`/api/sponsor/claims/${r.claimId}/post-check-recovery`} submitLabel={t("Decide")} success={t("Decided.")} fields={[
                { name: "method", label: t("Recovery"), type: "select", required: true, options: Object.entries(RECOVERY_WORDS).map(([value, label]) => ({ value, label: t(label) })) },
                { name: "amountRupees", label: t("Amount (₹), if not all that was paid"), type: "number", step: "0.01" },
              ]} />
            </Card>
          ))}
        </div>
      )}
    </AppShell>
  );
}
