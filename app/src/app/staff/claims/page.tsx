import { notFound } from "next/navigation";
import { t } from "@/i18n";
import { PageHeader } from "@/components/ui";
import { AppShell, roleLabel, staffNav } from "@/components/shell";
import { ClaimTable } from "@/components/claim-views";
import { allClaims, isStatus } from "@/lib/claim-lists";
import { CLAIM_STATUSES, STATUS_LABELS } from "@/lib/claim-status";
import { getPool } from "@/lib/db";
import { requireStaff } from "@/lib/page-auth";
import { canTrace } from "@/lib/trace";

export const dynamic = "force-dynamic";
export const metadata = { title: "All claims" };

/** Every submitted claim, for those who trace (sponsors and owners); each opens on its trace page. */
export default async function AllClaims({ searchParams }: { searchParams: Promise<{ status?: string; page?: string }> }) {
  const p = await requireStaff();
  if (!canTrace(p.roles)) notFound();
  const q = await searchParams;
  const status = isStatus(q.status) ? q.status : undefined;
  const page = Math.max(0, Number.parseInt(q.page ?? "0", 10) || 0);
  const { rows, more } = await allClaims(getPool(), { status, page });
  const at = (n: number) => `/staff/claims?${new URLSearchParams({ ...(status ? { status } : {}), page: String(n) })}`;
  return (
    <AppShell home="/staff" nav={staffNav(p.roles)} roleLabel={roleLabel(p.roles)}>
      <PageHeader title={t("All claims")} subtitle={t("Every claim a student has submitted, newest first. Open one to see what was asked and everything that happened to it.")} />
      <div className="stack">
        <form method="get" className="row" aria-label={t("Filter")}>
          <div className="field" style={{ flex: 1 }}><label htmlFor="status">{t("Status")}</label>
            <select id="status" name="status" className="input" defaultValue={status ?? ""}>
              <option value="">{t("Any status")}</option>
              {CLAIM_STATUSES.filter((s) => s !== "draft").map((s) => <option key={s} value={s}>{t(STATUS_LABELS[s])}</option>)}
            </select></div>
          <button className="btn" type="submit" style={{ alignSelf: "end" }}>{t("Show")}</button>
        </form>
        <ClaimTable caption={t("Claims")} rows={rows} href={(r) => `/staff/trace/claims/${r.id}`} empty={t("No claims.")} />
        {page > 0 || more ? (
          <p className="row">
            {page > 0 ? <a href={at(page - 1)}>{t("Newer")}</a> : null}
            {more ? <a href={at(page + 1)}>{t("Older")}</a> : null}
          </p>
        ) : null}
      </div>
    </AppShell>
  );
}
