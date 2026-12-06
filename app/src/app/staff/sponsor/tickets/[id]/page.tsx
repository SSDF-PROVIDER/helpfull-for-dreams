import { notFound } from "next/navigation";
import { z } from "zod";
import { t } from "@/i18n";
import { Card, PageHeader, fmtDate } from "@/components/ui";
import { AppShell, roleLabel, staffNav } from "@/components/shell";
import { ApiForm } from "@/components/client/api-form";
import { getPool } from "@/lib/db";
import { DomainError } from "@/lib/domain-error";
import { requireStaff } from "@/lib/page-auth";
import { sponsorTicket, TICKET_WORDS } from "@/lib/tickets";

export const dynamic = "force-dynamic";
export const metadata = { title: "Ticket" };

export default async function SponsorTicket({ params }: { params: Promise<{ id: string }> }) {
  const p = await requireStaff({ roles: ["sponsor"] });
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) notFound();
  const { ticket, messages, student } = await sponsorTicket(getPool(), id, p.personId).catch((e: unknown) => {
    if (e instanceof DomainError) notFound();
    throw e;
  });
  const open = ticket.status !== "closed";
  return (
    <AppShell home="/staff" nav={staffNav(p.roles)} roleLabel={roleLabel(p.roles)}>
      <PageHeader title={`${ticket.ref}: ${ticket.subject}`} subtitle={`${student.name ?? "?"} (${student.studentId ?? "?"})${ticket.claimRef ? ` - ${t("claim")} ${ticket.claimRef}` : ""} - ${t(TICKET_WORDS[ticket.status])}${open ? ` - ${t("answer by {when}", { when: fmtDate(ticket.respondBy) })}` : ""}`} />
      <Card title={t("Messages")}>
        <ul className="stack" style={{ listStyle: "none", padding: 0 }}>
          {messages.map((m) => <li key={m.id}><strong>{m.from === "student" ? t("Student") : m.from === "sponsor" ? t("Sponsor") : t("The fund")}</strong> <span className="muted">{fmtDate(m.at)}</span><p style={{ whiteSpace: "pre-wrap", margin: ".25rem 0 0" }}>{m.body}</p></li>)}
        </ul>
      </Card>
      {open ? (
        <div className="stack" style={{ marginTop: "1rem" }}>
          <Card title={t("Answer")}>
            <ApiForm endpoint={`/api/sponsor/tickets/${ticket.id}/reply`} submitLabel={t("Send answer")} success={t("Sent. The student was told.")} fields={[{ name: "body", label: t("Your answer"), type: "textarea", required: true, maxLength: 2000 }]} />
          </Card>
          <Card title={t("Close")}>
            <ApiForm endpoint={`/api/sponsor/tickets/${ticket.id}/close`} submitLabel={t("Close the ticket")} variant="secondary" success={t("Closed.")} fields={[{ name: "body", label: t("A last word to the student (optional)"), type: "textarea", maxLength: 2000 }]} />
          </Card>
        </div>
      ) : null}
    </AppShell>
  );
}
