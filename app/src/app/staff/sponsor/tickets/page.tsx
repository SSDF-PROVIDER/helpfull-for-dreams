import { t } from "@/i18n";
import { Badge, DataTable, EmptyState, LinkButton, PageHeader, fmtDate } from "@/components/ui";
import { AppShell, roleLabel, staffNav } from "@/components/shell";
import { getPool } from "@/lib/db";
import { waitingTickets } from "@/lib/messaging";
import { requireStaff } from "@/lib/page-auth";

export const dynamic = "force-dynamic";
export const metadata = { title: "Help requests" };

type Row = Awaited<ReturnType<typeof waitingTickets>>[number];

// Students' help requests that are not closed yet: unanswered first, soonest due first.
export default async function SponsorTickets() {
  const p = await requireStaff({ roles: ["sponsor"] });
  const tickets = await waitingTickets(getPool());
  return (
    <AppShell home="/staff" nav={staffNav(p.roles)} roleLabel={roleLabel(p.roles)}>
      <PageHeader title={t("Help requests")} subtitle={t("Students who asked the fund for help. Each should be answered by its due date.")} />
      {tickets.length === 0 ? (
        <EmptyState title={t("Nothing is waiting.")}><p>{t("New requests appear here and in your messages.")}</p></EmptyState>
      ) : (
        <DataTable<Row> caption={t("Open help requests")} rows={tickets} rowKey={(r) => r.id} columns={[
          { header: t("Claim"), cell: (r) => r.claimRef },
          { header: t("Kind"), cell: (r) => (r.kind === "not_received" ? t("Payment not received") : t("Help")) },
          { header: t("Asked on"), cell: (r) => fmtDate(r.createdAt) },
          { header: t("Answer by"), cell: (r) => fmtDate(r.dueAt) },
          { header: t("Status"), cell: (r) => (r.status === "answered" ? <Badge tone="ok">{t("Answered")}</Badge> : r.overdue ? <Badge tone="danger">{t("Overdue")}</Badge> : <Badge tone="info">{t("Waiting")}</Badge>) },
          { header: t("Details"), cell: (r) => <LinkButton href={`/staff/sponsor/tickets/${r.id}`} variant="secondary" aria-label={`${t("Open")} ${r.claimRef}`}>{t("Open")}</LinkButton> },
        ]} />
      )}
    </AppShell>
  );
}
