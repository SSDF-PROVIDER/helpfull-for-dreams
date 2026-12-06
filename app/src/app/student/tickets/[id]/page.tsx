import { notFound } from "next/navigation";
import { t } from "@/i18n";
import { Alert, Card, LinkButton, PageHeader, fmtDate } from "@/components/ui";
import { AppShell, studentNav } from "@/components/shell";
import { ApiForm } from "@/components/client/api-form";
import { MessageList } from "@/components/message-list";
import { getPool } from "@/lib/db";
import { MESSAGE_LIMITS, MessageError, ticketThread } from "@/lib/messaging";
import { requireStudent } from "@/lib/page-auth";

export const dynamic = "force-dynamic";
export const metadata = { title: "My help request" };

export default async function MyTicket({ params }: { params: Promise<{ id: string }> }) {
  const p = await requireStudent();
  const { id } = await params;
  const found = await ticketThread(getPool(), { ticketId: id, viewer: { personId: p.personId, role: "student" } }).catch((e) => { if (e instanceof MessageError) return null; throw e; });
  if (!found) notFound(); // someone else's request looks exactly like one that is not there
  const { ticket, messages } = found;
  return (
    <AppShell home="/student" nav={studentNav()} roleLabel={t("Student")}>
      <PageHeader title={`${t("Help request")} · ${ticket.claimRef}`} subtitle={t("Asked on {when}", { when: fmtDate(ticket.createdAt) })} />
      <div className="stack">
        <MessageList messages={messages} empty={t("No messages yet.")} />
        {ticket.status === "closed" ? (
          <Alert kind="info" title={t("This request is closed.")}><p>{t("If you still need help, open the claim and ask again.")}</p></Alert>
        ) : (
          <Card title={t("Add to this request")}>
            <ApiForm endpoint={`/api/student/tickets/${ticket.id}`} submitLabel={t("Send")} success={t("Sent.")} fields={[{ name: "body", label: t("Your message"), type: "textarea", required: true, maxLength: MESSAGE_LIMITS.bodyMax }]} />
          </Card>
        )}
        <p><LinkButton href="/student/tickets" variant="secondary">{t("All my help requests")}</LinkButton> <LinkButton href={`/student/claims/${ticket.claimId}`} variant="secondary">{t("Open the claim")}</LinkButton></p>
      </div>
    </AppShell>
  );
}
