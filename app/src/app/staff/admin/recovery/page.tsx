import { t } from "@/i18n";
import { Alert, Card, EmptyState, PageHeader, fmtDate } from "@/components/ui";
import { AppShell, roleLabel, staffNav } from "@/components/shell";
import { ActionButton } from "@/components/client/action-button";
import { ApiForm } from "@/components/client/api-form";
import { recoveryQueue } from "@/lib/contact";
import { getPool } from "@/lib/db";
import { requireStaff } from "@/lib/page-auth";

export const dynamic = "force-dynamic";
export const metadata = { title: "Lost access" };

export default async function Recovery() {
  const p = await requireStaff({ roles: ["admin"] });
  const items = await recoveryQueue(getPool());
  return (
    <AppShell home="/staff" nav={staffNav(p.roles)} roleLabel={roleLabel(p.roles)}>
      <PageHeader title={t("Lost access")} subtitle={t("Students who cannot receive codes. Check who they are in person first.")} />
      <Alert kind="info" title={t("You never see or type an email address.")}><p>{t("The student gave a new email. After you approve, there is a 48 hour wait and the old email and number are told, so a thief cannot take over the account.")}</p></Alert>
      <div className="stack" style={{ marginTop: "1rem" }}>
        {items.length === 0 ? <EmptyState title={t("No requests are waiting.")} /> : items.map((i) => (
          <Card key={i.id} as="article" title={`${i.name ?? "?"} (${i.studentId ?? "?"})`}>
            <p className="muted">{t("Asked on {when}", { when: fmtDate(i.requestedAt) })}{i.passingYear ? ` - ${t("passing year")} ${i.passingYear}` : ""}</p>
            <ApiForm endpoint={`/api/admin/recovery/${i.id}/decision`} submitLabel={t("Approve: start the 48 hour wait")} success={t("Approved. The 48 hour wait has started.")} fields={[
              { name: "decision", label: "", type: "hidden", value: "approve" },
              { name: "identityChecked", label: t("I have checked this person's identity in person (for example with their college ID)."), type: "checkbox", required: true },
            ]} />
            <div style={{ marginTop: ".75rem" }}><ActionButton endpoint={`/api/admin/recovery/${i.id}/decision`} body={{ decision: "reject" }} label={t("Reject")} variant="secondary" askReason reasonLabel={t("Why is it rejected?")} successText={t("Rejected.")} /></div>
          </Card>
        ))}
      </div>
    </AppShell>
  );
}
