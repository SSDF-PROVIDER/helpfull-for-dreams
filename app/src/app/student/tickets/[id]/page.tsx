import { notFound } from "next/navigation";
import { z } from "zod";
import { t } from "@/i18n";
import { Card, PageHeader, fmtDate } from "@/components/ui";
import { AppShell } from "@/components/shell";
import { ApiForm } from "@/components/client/api-form";
import { getPool } from "@/lib/db";
import { DomainError } from "@/lib/domain-error";
import { requireStudent } from "@/lib/page-auth";
import { studentTicket } from "@/lib/tickets";

export const dynamic = "force-dynamic";
export const metadata = { title: "Ticket" };

export default async function StudentTicket({ params }: { params: Promise<{ id: string }> }) {
  const p = await requireStudent();
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) notFound();
  const { ticket, messages } = await studentTicket(getPool(), id, p.personId).catch((e: unknown) => {
    if (e instanceof DomainError) notFound();
    throw e;
  });
  const nav = [{ href: "/student", label: t("Home") }, { href: "/student/claims", label: t("My claims") }, { href: "/student/tickets", label: t("Help") }];
  return (
    <AppShell home="/student" nav={nav} roleLabel={t("Student")}>
      <PageHeader title={`${ticket.ref}: ${ticket.subject}`} subtitle={ticket.claimRef ? t("About claim {ref}", { ref: ticket.claimRef }) : undefined} />
      <Card title={t("Messages")}>
        <ul className="stack" style={{ listStyle: "none", padding: 0 }}>
          {messages.map((m) => <li key={m.id}><strong>{m.from === "student" ? t("You") : m.from === "sponsor" ? t("Sponsor") : t("The fund")}</strong> <span className="muted">{fmtDate(m.at)}</span><p style={{ whiteSpace: "pre-wrap", margin: ".25rem 0 0" }}>{m.body}</p></li>)}
        </ul>
        {ticket.status === "closed"
          ? <p className="muted">{t("This ticket is closed. Open a new one if you still need help.")}</p>
          : <ApiForm endpoint={`/api/student/tickets/${ticket.id}`} submitLabel={t("Send")} success={t("Sent.")} fields={[{ name: "body", label: t("Add a message"), type: "textarea", required: true, maxLength: 2000 }]} />}
      </Card>
    </AppShell>
  );
}
