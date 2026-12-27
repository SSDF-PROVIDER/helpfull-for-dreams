import { t, tr } from "@/i18n";
import { Alert, Card, DataTable, PageHeader, fmtDate } from "@/components/ui";
import { AppShell, roleLabel, staffNav } from "@/components/shell";
import { ActionButton } from "@/components/client/action-button";
import { ApiForm } from "@/components/client/api-form";
import { statusBadge } from "@/components/status";
import { getPool } from "@/lib/db";
import { requireStaff } from "@/lib/page-auth";
import { CREATABLE_ROLES, ONE_OWNER_ROLES, isOneOwnerRole } from "@/lib/permissions";
import { listStaff } from "@/lib/staff-admin";
import type { StaffMember } from "@/lib/staff-admin";

/** What each role the owners create may do, in the words of the invite form. */
const ROLE_HINTS: Record<(typeof CREATABLE_ROLES)[number], string> = {
  sponsor: tr("Sponsor (pays claims, sets rules)"), admin: tr("Admin (student records only)"), volunteer: tr("Volunteer (pays approved amounts only)"), reviewer: tr("Reviewer (advises on the claims a sponsor gives them)"),
};

export const dynamic = "force-dynamic";
export const metadata = { title: "Team" };

export default async function Team() {
  const p = await requireStaff({ roles: ["owner"] });
  const staff = await listStaff(getPool());
  return (
    <AppShell home="/staff" nav={staffNav(p.roles)} roleLabel={roleLabel(p.roles)}>
      <PageHeader title={t("Team")} subtitle={t("Sponsors, admins, volunteers and reviewers. Adding or removing a sponsor, admin or volunteer needs a second owner to approve (or yourself, if you are the only owner); you add or remove a {alone} yourself.", { alone: ONE_OWNER_ROLES.join(", ") })} />
      <div className="stack">
        <Card title={t("Add a team member")}>
          <p className="muted">{t("A {alone} is invited at once. For any other role, another owner sees the request under 'Waiting for you', and only when they approve is an invite created.", { alone: ONE_OWNER_ROLES.join(", ") })}</p>
          <ApiForm endpoint="/api/owner/staff/propose" submitLabel={t("Send")} success={t("Sent. A second owner now has to approve it. If you are the only owner, approve it yourself under Waiting for you.")} inviteSuccess={t("Invited.")} fields={[
            { name: "name", label: t("Full name"), required: true, autoComplete: "off" },
            { name: "email", label: t("Email address"), type: "email", required: true, autoComplete: "off" },
            { name: "role", label: t("Role"), type: "select", required: true, options: CREATABLE_ROLES.map((r) => ({ value: r, label: t(ROLE_HINTS[r]) })) },
          ]} />
        </Card>
        <DataTable<StaffMember> caption={t("Staff")} rows={staff} rowKey={(s) => s.personId} columns={[
          { header: t("Name"), cell: (s) => <>{s.name ?? "?"}<br /><span className="muted">{s.email ?? ""}</span></> },
          { header: t("Roles"), cell: (s) => <span className="row">{s.roles.map((r) => <span key={r.role}>{r.role} {statusBadge(r.status)}</span>)}</span> },
          { header: t("Last signed in"), cell: (s) => (s.setUp ? fmtDate(s.lastLoginAt) : t("not set up yet")) },
          { header: t("Action"), cell: (s) => (
            <span className="stack">
              {s.roles.filter((r) => r.status === "active" && (CREATABLE_ROLES as readonly string[]).includes(r.role) && s.personId !== p.personId).map((r) => isOneOwnerRole(r.role) ? (
                <ActionButton key={r.role} endpoint="/api/owner/staff/deactivate" body={{ personId: s.personId, role: r.role }} variant="danger" label={t("Deactivate {role}", { role: r.role })} confirm={t("Deactivate this {role} now? They are signed out at once.", { role: r.role })} successText={t("Deactivated.")} />
              ) : (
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
