import { t } from "@/i18n";
import { Badge, DataTable, EmptyState, LinkButton, PageHeader, fmtDate } from "@/components/ui";
import { AppShell, studentNav } from "@/components/shell";
import { getPool } from "@/lib/db";
import { ticketsOfStudent } from "@/lib/messaging";
import type { Ticket } from "@/lib/messaging";
import { requireStudent } from "@/lib/page-auth";

export const dynamic = "force-dynamic";
export const metadata = { title: "My help requests" };

const STATUS: Record<Ticket["status"], string> = { open: "Waiting for the fund", answered: "Answered", closed: "Closed" };

export default async function MyTickets() {
  const p = await requireStudent();
  const tickets = await ticketsOfStudent(getPool(), p.personId);
  return (
    <AppShell home="/student" nav={studentNav()} roleLabel={t("Student")}>
      <PageHeader title={t("My help requests")} subtitle={t("Questions you asked the fund. You can ask for help from any claim.")} />
      {tickets.length === 0 ? (
        <EmptyState title={t("You have not asked for help yet.")}><p>{t("Open one of your claims and use “Ask for help”.")}</p></EmptyState>
      ) : (
        <DataTable<Ticket> caption={t("Your help requests")} rows={tickets} rowKey={(r) => r.id} columns={[
          { header: t("Claim"), cell: (r) => r.claimRef },
          { header: t("Asked on"), cell: (r) => fmtDate(r.createdAt) },
          { header: t("Status"), cell: (r) => <Badge tone={r.status === "answered" ? "ok" : r.status === "closed" ? "neutral" : "info"}>{t(STATUS[r.status])}</Badge> },
          { header: t("Details"), cell: (r) => <LinkButton href={`/student/tickets/${r.id}`} variant="secondary" aria-label={`${t("Open")} ${r.claimRef}`}>{t("Open")}</LinkButton> },
        ]} />
      )}
    </AppShell>
  );
}
