import { notFound } from "next/navigation";
import { z } from "zod";
import { t } from "@/i18n";
import { Alert, Badge, Card, DataTable, LinkButton, PageHeader, fmtDate } from "@/components/ui";
import { AppShell, roleLabel, staffNav } from "@/components/shell";
import { ActionButton } from "@/components/client/action-button";
import { ApiForm } from "@/components/client/api-form";
import { categoryFields, periodLabel } from "@/components/category-fields";
import { categoryHistory } from "@/lib/categories";
import type { CategoryVersion } from "@/lib/categories";
import { getPool } from "@/lib/db";
import { formatRupees } from "@/lib/money";
import { requireStaff } from "@/lib/page-auth";

export const dynamic = "force-dynamic";
export const metadata = { title: "Category" };

export default async function CategoryPage({ params }: { params: Promise<{ id: string }> }) {
  const p = await requireStaff({ roles: ["sponsor"] });
  const { id } = await params;
  const history = z.string().uuid().safeParse(id).success ? await categoryHistory(getPool(), id) : [];
  const now = history[0];
  if (!now) notFound();
  return (
    <AppShell home="/staff" nav={staffNav(p.roles)} roleLabel={roleLabel(p.roles)}>
      <PageHeader title={now.name} subtitle={`${now.group} · ${periodLabel(now.supportPeriod)} · ${t("version {n}", { n: now.version })}`} />
      <div className="stack">
        <p><LinkButton href="/staff/sponsor/categories" variant="ghost">{t("Back to all categories")}</LinkButton></p>
        {now.retired ? (
          <Alert kind="warning" title={t("This category is retired.")}><p>{t("Students cannot start new claims in it. Claims already made are not affected. To change it, open it again first.")}</p></Alert>
        ) : null}
        {now.retired ? null : (
          <Card title={t("Change it")}>
            <ApiForm endpoint="/api/sponsor/categories/propose" submitLabel={t("Ask for approval")} success={t("Sent. A second sponsor now has to approve it. If you are the only sponsor, approve it yourself under Waiting for you.")} reset={false}
              fields={[{ name: "op", label: "op", type: "hidden", value: "edit" }, { name: "categoryId", label: "id", type: "hidden", value: now.categoryId }, ...categoryFields(now)]} />
          </Card>
        )}
        <Card title={now.retired ? t("Open it again") : t("Retire it")}>
          <p className="muted">{now.retired ? t("It takes new claims again once a second sponsor approves.") : t("It takes no new claims once a second sponsor approves. Claims already made keep going.")}</p>
          <ActionButton endpoint="/api/sponsor/categories/propose" body={{ op: now.retired ? "restore" : "retire", categoryId: now.categoryId }} label={now.retired ? t("Ask to open it again") : t("Ask to retire it")}
            variant={now.retired ? "primary" : "danger"} askReason reasonLabel={t("Why?")} successText={t("Sent. A second sponsor now has to approve it. If you are the only sponsor, approve it yourself under Waiting for you.")} then="none" />
        </Card>
        <DataTable<CategoryVersion> caption={t("Version history")} rows={history} rowKey={(v) => v.id} columns={[
          { header: t("Version"), cell: (v) => v.version },
          { header: t("Saved"), cell: (v) => fmtDate(v.createdAt) },
          { header: t("Min / Typical / Max"), cell: (v) => `${formatRupees(v.minPaise)} / ${formatRupees(v.typicalPaise)} / ${formatRupees(v.maxPaise)}` },
          { header: t("Kinds of claim"), cell: (v) => v.claimTypes.join(", ") },
          { header: t("Status"), cell: (v) => (v.retired ? <Badge tone="danger">{t("Retired")}</Badge> : <Badge tone="ok">{t("Open")}</Badge>) },
          { header: t("Why"), cell: (v) => v.reason ?? "" },
        ]} />
      </div>
    </AppShell>
  );
}
