import { t } from "@/i18n";
import { Badge, DataTable, PageHeader, fmtDate } from "@/components/ui";
import { AppShell, roleLabel, staffNav } from "@/components/shell";
import { getPool } from "@/lib/db";
import { requireStaff } from "@/lib/page-auth";
import { sponsorTickets, TICKET_WORDS } from "@/lib/tickets";

export const dynamic = "force-dynamic";
export const metadata = { title: "Tickets" };

export default async function SponsorTickets() {
  const p = await requireStaff({ roles: ["sponsor"] });
  const rows = await sponsorTickets(getPool());
  return (
    <AppShell home="/staff" nav={staffNav(p.roles)} roleLabel={roleLabel(p.roles)}>
      <PageHeader title={t("Tickets")} subtitle={t("Student help and 'not received'. Answer each within 30 days (the grievance response target).")} />
      <DataTable caption={t("Tickets")} rowKey={(r) => r.id} rows={rows} empty={t("No tickets.")} columns={[
        { header: t("Ticket"), cell: (r) => <a href={`/staff/sponsor/tickets/${r.id}`}>{r.ref}</a> },
        { header: t("Kind"), cell: (r) => (r.kind === "not_received" ? <Badge tone="warn">{t("Not received")}</Badge> : t("Help")) },
        { header: t("Subject"), cell: (r) => r.subject },
        { header: t("Claim"), cell: (r) => r.claimRef ?? "-" },
        { header: t("Status"), cell: (r) => t(TICKET_WORDS[r.status]) },
        { header: t("Answer by"), cell: (r) => (r.overdue ? <Badge tone="danger">{t("Overdue")} {fmtDate(r.respondBy)}</Badge> : r.status === "closed" ? "-" : fmtDate(r.respondBy)) },
      ]} />
    </AppShell>
  );
}
