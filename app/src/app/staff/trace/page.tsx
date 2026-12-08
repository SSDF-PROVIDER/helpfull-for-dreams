import { t } from "@/i18n";
import { DataTable, PageHeader } from "@/components/ui";
import { AppShell, roleLabel, staffNav } from "@/components/shell";
import { getPool } from "@/lib/db";
import { formatRupees } from "@/lib/money";
import { requireStaff } from "@/lib/page-auth";
import { STATUS_LABELS } from "@/lib/claim-status";
import { traceSearch } from "@/lib/trace";
import type { SearchHit } from "@/lib/trace";

export const dynamic = "force-dynamic";
export const metadata = { title: "Trace" };

function link(h: SearchHit) {
  switch (h.kind) {
    case "claim": return <a href={`/staff/trace/claims/${h.claimId}`}>{h.ref}</a>;
    case "donation": return <a href={`/staff/audit?entity=${h.donationId}`}>{h.ref}</a>;
    case "person": return <a href={`/staff/audit?subject=${h.personId}`}>{h.name ?? t("Erased person")}</a>;
    case "day": return <a href={`/staff/audit?day=${h.day}`}>{t("Audit log for {day}", { day: h.day })}</a>;
  }
}
function what(h: SearchHit) {
  switch (h.kind) {
    case "claim": return `${t("Claim")}: ${STATUS_LABELS[h.status]}`;
    case "donation": return `${t("Donation")}: ${formatRupees(h.amountPaise)}`;
    case "person": return t("Person");
    case "day": return t("Day");
  }
}

export default async function Trace({ searchParams }: { searchParams: Promise<{ q?: string }> }) {
  const p = await requireStaff({ roles: ["sponsor", "owner"] });
  const q = ((await searchParams).q ?? "").slice(0, 120);
  const role = p.roles.includes("sponsor") ? "sponsor" : "owner";
  const hits = q.trim() ? await traceSearch(getPool(), { personId: p.personId, role }, q) : null;
  return (
    <AppShell home="/staff" nav={staffNav(p.roles)} roleLabel={roleLabel(p.roles)}>
      <PageHeader title={t("Trace")} subtitle={t("Find anything by claim or payment reference, UTR, donation, student ID, mobile, email or date, and see a claim's whole history.")} />
      <div className="stack">
        <form method="get" className="row" role="search" aria-label={t("Search")}>
          <div className="field" style={{ flex: 1 }}><label htmlFor="q">{t("Search")}</label>
            <input id="q" name="q" className="input" defaultValue={q} placeholder="SSDF-2026-000123, UTR, 2026-11-12…" autoFocus /></div>
          <button className="btn" type="submit" style={{ alignSelf: "end" }}>{t("Search")}</button>
        </form>
        {hits === null ? null : (
          <DataTable<SearchHit> caption={t("Results")} rows={hits} rowKey={(h) => (h.kind === "claim" ? h.claimId : h.kind === "person" ? h.personId : h.kind === "donation" ? h.ref : h.day)}
            empty={t("Nothing matches. References and UTRs must be typed in full.")} columns={[
              { header: t("Found"), cell: link },
              { header: t("What"), cell: what },
              { header: t("Matched by"), cell: (h) => h.why },
            ]} />
        )}
        <p className="muted">{t("Searches are recorded in the audit log (what was found, not what was typed).")} <a href="/staff/audit">{t("Audit log and chain check")}</a></p>
      </div>
    </AppShell>
  );
}
