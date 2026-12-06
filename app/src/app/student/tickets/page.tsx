import { t } from "@/i18n";
import { Badge, Card, DataTable, PageHeader, fmtDate } from "@/components/ui";
import { AppShell } from "@/components/shell";
import { ApiForm } from "@/components/client/api-form";
import { getPool } from "@/lib/db";
import { requireStudent } from "@/lib/page-auth";
import { myTickets, TICKET_WORDS } from "@/lib/tickets";

export const dynamic = "force-dynamic";
export const metadata = { title: "Help" };

export default async function StudentTickets() {
  const p = await requireStudent();
  const tickets = await myTickets(getPool(), p.personId);
  const nav = [{ href: "/student", label: t("Home") }, { href: "/student/claims", label: t("My claims") }, { href: "/student/tickets", label: t("Help") }];
  return (
    <AppShell home="/student" nav={nav} roleLabel={t("Student")}>
      <PageHeader title={t("Help")} subtitle={t("Ask the fund for help. A sponsor answers within 30 days, usually much sooner. For help with one claim, use the Help button on that claim.")} />
      <DataTable caption={t("My tickets")} rowKey={(r) => r.id} rows={tickets} empty={t("You have no tickets.")} columns={[
        { header: t("Ticket"), cell: (r) => <a href={`/student/tickets/${r.id}`}>{r.ref}</a> },
        { header: t("Subject"), cell: (r) => r.subject },
        { header: t("Claim"), cell: (r) => r.claimRef ?? "-" },
        { header: t("Status"), cell: (r) => (r.status === "answered" ? <Badge tone="info">{t(TICKET_WORDS[r.status])}</Badge> : t(TICKET_WORDS[r.status])) },
        { header: t("Opened"), cell: (r) => fmtDate(r.createdAt) },
      ]} />
      <div style={{ marginTop: "1rem" }}>
        <Card title={t("Ask for help")}>
          <ApiForm endpoint="/api/student/tickets" submitLabel={t("Open a ticket")} success={t("Your ticket was opened.")} fields={[
            { name: "subject", label: t("Subject"), required: true, maxLength: 200 },
            { name: "body", label: t("What do you need?"), type: "textarea", required: true, maxLength: 2000 },
          ]} />
        </Card>
      </div>
    </AppShell>
  );
}
