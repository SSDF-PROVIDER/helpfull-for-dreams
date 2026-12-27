import { t } from "@/i18n";
import { Alert, Badge, Card, DataTable, LinkButton, PageHeader } from "@/components/ui";
import { AppShell, roleLabel, staffNav } from "@/components/shell";
import { ApiForm } from "@/components/client/api-form";
import { categoryFields, periodLabel } from "@/components/category-fields";
import { reviewCycleWords } from "@/lib/review-cycles";
import { listCategories, openState } from "@/lib/categories";
import type { CategoryVersion } from "@/lib/categories";
import { getPool } from "@/lib/db";
import { formatRupees } from "@/lib/money";
import { requireStaff } from "@/lib/page-auth";

export const dynamic = "force-dynamic";
export const metadata = { title: "Categories" };

export default async function Categories() {
  const p = await requireStaff({ roles: ["sponsor"] });
  const categories = await listCategories(getPool(), { includeRetired: true });
  return (
    <AppShell home="/staff" nav={staffNav(p.roles)} roleLabel={roleLabel(p.roles)}>
      <PageHeader title={t("Categories")} subtitle={t("What students can claim for, and how much. Every change needs a second sponsor and saves a new version. Claims already made keep the version they were made under.")} />
      <div className="stack">
        <DataTable<CategoryVersion> caption={t("Categories")} rows={categories} rowKey={(c) => c.categoryId} empty={t("No categories yet. Add the first one below.")} columns={[
          { header: t("Name"), cell: (c) => <><strong>{c.name}</strong><br /><span className="muted">{c.group}</span></> },
          { header: t("Max renews"), cell: (c) => periodLabel(c.supportPeriod) },
          { header: t("Min / Typical / Max"), cell: (c) => `${formatRupees(c.minPaise)} / ${formatRupees(c.typicalPaise)} / ${formatRupees(c.maxPaise)}` },
          { header: t("Kinds of claim"), cell: (c) => <span className="row">{c.claimTypes.map((k) => <Badge key={k}>{k}</Badge>)}{c.health ? <Badge tone="info">{t("health")}</Badge> : null}{c.emergency ? <Badge tone="warn">{t("emergency")}</Badge> : null}{c.quotationRequired ? <Badge>{t("quotation")}</Badge> : null}{c.reviewCycle ? <Badge tone="info">{t("reviewed {when}", { when: t(reviewCycleWords(c.reviewCycle, c.reviewDay ?? null)) })}</Badge> : null}</span> },
          { header: t("Status"), cell: (c) => {
            if (c.retired) return <Badge tone="danger">{t("Retired")}</Badge>;
            const w = openState(c);
            const dates = c.openFrom || c.openUntil ? <><br /><span className="muted">{c.openFrom ?? "…"} {t("to")} {c.openUntil ?? "…"}</span></> : null;
            return <>{w.open ? <Badge tone="ok">{t("Open")}</Badge> : <Badge tone="warn">{t("Not taking claims now")}</Badge>}{dates}</>;
          } },
          { header: t("Action"), cell: (c) => <LinkButton href={`/staff/sponsor/categories/${c.categoryId}`} variant="secondary">{t("Open {name}", { name: c.name })}</LinkButton> },
        ]} />
        <Card title={t("Add a category")}>
          <p className="muted">{t("Another sponsor will see this under 'Waiting for you'. The category exists only after they approve.")}</p>
          <ApiForm endpoint="/api/sponsor/categories/propose" submitLabel={t("Ask for approval")} success={t("Sent. A second sponsor now has to approve it. If you are the only sponsor, approve it yourself under Waiting for you.")}
            fields={[{ name: "op", label: "op", type: "hidden", value: "create" }, ...categoryFields()]} />
        </Card>
        <Alert kind="info" title={t("Amounts come from the cost survey.")}><p>{t("Set Min, Typical and Max from the survey the sponsors confirmed, not from guesses.")}</p></Alert>
      </div>
    </AppShell>
  );
}
