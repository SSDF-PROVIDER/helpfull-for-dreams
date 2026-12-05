import { t } from "@/i18n";
import { Alert, Card, PageHeader, fmtDate } from "@/components/ui";
import { AppShell, roleLabel, staffNav } from "@/components/shell";
import { ApiForm } from "@/components/client/api-form";
import { statusBadge } from "@/components/status";
import { getPool } from "@/lib/db";
import { requireStaff } from "@/lib/page-auth";
import { findStudent } from "@/lib/students-admin";

export const dynamic = "force-dynamic";
export const metadata = { title: "Students" };

export default async function Students({ searchParams }: { searchParams: Promise<{ studentId?: string }> }) {
  const p = await requireStaff({ roles: ["admin"] });
  const { studentId } = await searchParams;
  const s = studentId ? await findStudent(getPool(), studentId) : null;
  const changeable = s && !s.erased;
  return (
    <AppShell home="/staff" nav={staffNav(p.roles)} roleLabel={roleLabel(p.roles)}>
      <PageHeader title={t("Students")} subtitle={t("Find a student by their exact student ID.")} />
      <div className="stack">
        <form method="get" className="row" aria-label={t("Find a student")}>
          <div className="field"><label htmlFor="sid">{t("Student ID")}</label><input id="sid" name="studentId" className="input" defaultValue={studentId} required autoComplete="off" /></div>
          <button className="btn" type="submit" style={{ alignSelf: "end" }}>{t("Search")}</button>
        </form>
        {studentId && !s ? <Alert kind="warning" title={t("No student has that ID.")} /> : null}
        {s ? (
          <>
            <Card title={s.name ?? t("Student")}>
              <dl>
                <dt>{t("Student ID")}</dt><dd className="mono">{s.studentId}</dd>
                <dt>{t("Passing year")}</dt><dd>{s.passingYear}</dd>
                <dt>{t("Status")}</dt><dd>{statusBadge(s.status)}</dd>
                <dt>{t("Joined")}</dt><dd>{fmtDate(s.activatedAt)} ({s.source === "roll_list" ? t("from the roll list") : t("through a proof upload")})</dd>
              </dl>
              <Alert kind="info" title={t("Contact and bank details")}><p>{t("You cannot see or change these. Only the student can, with a code and a 48 hour wait.")}</p></Alert>
            </Card>
            {changeable ? (
              <>
                <Card title={t("Change the student ID, passing year or status")}>
                  <p className="muted">{t("You must give a reason. You will be asked for a fresh authenticator code. This is kept in the audit log.")}</p>
                  {s.status === "graduated" || s.status === "expired" ? <p className="muted">{t("Graduated and expired follow the dates, so they cannot be set by hand. A later passing year brings the student back to active.")}</p> : null}
                  <ApiForm endpoint="/api/admin/students/edit" submitLabel={t("Save the change")} success={t("Saved.")} reset={false} nest={{ changes: ["studentId", "passingYear", "status"] }} fields={[
                    { name: "personId", label: "", type: "hidden", value: s.personId },
                    { name: "studentId", label: t("Student ID"), required: true, defaultValue: s.studentId ?? "", maxLength: 40 },
                    { name: "passingYear", label: t("Passing year"), type: "number", inputMode: "numeric", required: true, defaultValue: String(s.passingYear) },
                    { name: "status", label: t("Status"), type: "select", defaultValue: "", options: [{ value: "", label: t("Keep as it is ({status})", { status: s.status.replace("_", " ") }) }, { value: "active", label: t("Active") }, { value: "suspended", label: t("Suspended (cannot sign in or claim)") }, { value: "dropped_out", label: t("Dropped out (no new claims; can still close bills)") }] },
                    { name: "reason", label: t("Why are you changing this?"), type: "textarea", required: true, maxLength: 500 },
                  ]} />
                </Card>
                <Card title={t("Change the student's name")}>
                  <p className="muted">{t("A second admin or a sponsor has to approve a name change.")}</p>
                  <ApiForm endpoint="/api/admin/students/name-change" submitLabel={t("Ask for approval")} success={t("Sent. A second person has to approve it.")} fields={[
                    { name: "personId", label: "", type: "hidden", value: s.personId },
                    { name: "newName", label: t("Correct name"), required: true, maxLength: 120 },
                    { name: "reason", label: t("Why is the name changing?"), type: "textarea", required: true, maxLength: 500 },
                  ]} />
                </Card>
              </>
            ) : <Alert kind="warning" title={t("This student's data was erased, so nothing can be changed.")} />}
          </>
        ) : null}
      </div>
    </AppShell>
  );
}
