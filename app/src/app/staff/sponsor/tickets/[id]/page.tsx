import { notFound } from "next/navigation";
import { t } from "@/i18n";
import { Alert, Card, LinkButton, PageHeader, fmtDate } from "@/components/ui";
import { AppShell, roleLabel, staffNav } from "@/components/shell";
import { ActionButton } from "@/components/client/action-button";
import { ApiForm } from "@/components/client/api-form";
import { MessageList } from "@/components/message-list";
import { getPool } from "@/lib/db";
import { MESSAGE_LIMITS, MessageError, ticketThread } from "@/lib/messaging";
import { formatRupees } from "@/lib/money";
import { paymentOfTicket } from "@/lib/not-received";
import { requireStaff } from "@/lib/page-auth";

export const dynamic = "force-dynamic";
export const metadata = { title: "Help request" };

export default async function SponsorTicket({ params }: { params: Promise<{ id: string }> }) {
  const p = await requireStaff({ roles: ["sponsor"] });
  const { id } = await params;
  const found = await ticketThread(getPool(), { ticketId: id, viewer: { personId: p.personId, role: "sponsor" } }).catch((e) => { if (e instanceof MessageError) return null; throw e; });
  if (!found) notFound();
  const { ticket, messages } = found;
  const payment = ticket.kind === "not_received" ? await paymentOfTicket(getPool(), ticket.id) : null; // #63
  return (
    <AppShell home="/staff" nav={staffNav(p.roles)} roleLabel={roleLabel(p.roles)}>
      <PageHeader title={`${ticket.kind === "not_received" ? t("Payment not received") : t("Help request")} · ${ticket.claimRef}`} subtitle={t("Asked on {when}. Answer by {due}.", { when: fmtDate(ticket.createdAt), due: fmtDate(ticket.dueAt) })} />
      <div className="stack">
        {payment ? (
          <Card title={t("The payment")}>
            <p>{payment.ref} · {formatRupees(payment.amountPaise)} · {t("UTR")} <strong>{payment.utr}</strong></p>
            <p className="muted">{t(payment.mode)} · {t("paid on")} {payment.paidOn} · {t("recorded")} {fmtDate(payment.recordedAt)}{payment.accountLast4 ? ` · ${t("to the account ending {last4}", { last4: payment.accountLast4 })}` : ""}</p>
            <p className="muted">{payment.status === "confirmed" ? (payment.confirmedVia === "statement" ? t("Confirmed by the bank statement.") : t("Confirmed by a second person.")) : payment.status === "returned" ? t("Returned by the bank.") : t("Not yet confirmed.")}</p>
          </Card>
        ) : null}
        <MessageList messages={messages} empty={t("No messages yet.")} />
        {ticket.status === "closed" ? (
          <Alert kind="info" title={t("This request is closed.")} />
        ) : (
          <>
            <Card title={t("Reply")}>
              <ApiForm endpoint={`/api/sponsor/tickets/${ticket.id}`} submitLabel={t("Send reply")} success={t("Sent.")} fields={[{ name: "body", label: t("Your reply"), type: "textarea", required: true, maxLength: MESSAGE_LIMITS.bodyMax }]} />
            </Card>
            <ActionButton endpoint={`/api/sponsor/tickets/${ticket.id}/close`} label={t("Close this request")} variant="secondary" confirm={t("Close this request? The student can open a new one if they still need help.")} />
          </>
        )}
        <p><LinkButton href="/staff/sponsor/tickets" variant="secondary">{t("All help requests")}</LinkButton></p>
      </div>
    </AppShell>
  );
}
