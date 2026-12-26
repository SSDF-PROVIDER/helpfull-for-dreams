import { t } from "@/i18n";
import { Alert, Card, DataTable, PageHeader, fmtDate } from "@/components/ui";
import { AppShell, roleLabel, staffNav } from "@/components/shell";
import { ActionButton } from "@/components/client/action-button";
import { ApiForm } from "@/components/client/api-form";
import { statusBadge } from "@/components/status";
import { getPool } from "@/lib/db";
import { requireStaff } from "@/lib/page-auth";
import { listStaff } from "@/lib/staff-admin";
import type { StaffMember } from "@/lib/staff-admin";

export const dynamic = "force-dynamic";
export const metadata = { title: "Team" };

export default async function Team() {
  const p = await requireStaff({ roles: ["owner"] });
  const staff = await listStaff(getPool());
  return (
    <AppShell home="/staff" nav={staffNav(p.roles)} roleLabel={roleLabel(p.roles)}>
      <PageHeader title={t("Team")} subtitle={t("Sponsors, admins and volunteers. Adding or removing one needs a second owner to approve (or yourself, if you are the only owner).")} />
      <div className="stack">
        <Card title={t("Add a sponsor, admin or volunteer")}>
          <p className="muted">{t("Another owner will see this request under 'Waiting for you'. Only when they approve is an invite created.")}</p>
          <ApiForm endpoint="/api/owner/staff/propose" submitLabel={t("Ask for approval")} success={t("Sent. A second owner now has to approve it. If you are the only owner, approve it yourself under Waiting for you.")} fields={[
            { name: "name", label: t("Full name"), required: true, autoComplete: "off" },
            { name: "email", label: t("Email address"), type: "email", required: true, autoComplete: "off" },
            { name: "role", label: t("Role"), type: "select", required: true, options: [{ value: "sponsor", label: t("Sponsor (pays claims, sets rules)") }, { value: "admin", label: t("Admin (student records only)") }, { value: "volunteer", label: t("Volunteer (pays approved amounts only)") }] },
          ]} />
        </Card>
        <DataTable<StaffMember> caption={t("Staff")} rows={staff} rowKey={(s) => s.personId} columns={[
          { header: t("Name"), cell: (s) => <>{s.name ?? "?"}<br /><span className="muted">{s.email ?? ""}</span></> },
          { header: t("Roles"), cell: (s) => <span className="row">{s.roles.map((r) => <span key={r.role}>{r.role} {statusBadge(r.status)}</span>)}</span> },
          { header: t("Last signed in"), cell: (s) => (s.setUp ? fmtDate(s.lastLoginAt) : t("not set up yet")) },
          { header: t("Action"), cell: (s) => (
            <span className="stack">
              {s.roles.filter((r) => r.status === "active" && (r.role === "sponsor" || r.role === "admin" || r.role === "volunteer") && s.personId !== p.personId).map((r) => (
                <ActionButton key={r.role} endpoint="/api/owner/staff/deactivate" body={{ personId: s.personId, role: r.role }} variant="danger" label={t("Deactivate {role}", { role: r.role })} confirm={t("Ask a second owner to approve deactivating this {role}?", { role: r.role })} successText={t("Sent. A second owner has to approve it.")} then="none" />
              ))}
            </span>
          ) },
        ]} />
        <Alert kind="info" title={t("Keep at least two sponsors and two owners.")}><p>{t("Without them the two-person rule cannot work.")}</p></Alert>
      </div>
    </AppShell>
  );
}
