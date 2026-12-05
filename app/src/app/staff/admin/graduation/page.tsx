import { t } from "@/i18n";
import { Alert, EmptyState, PageHeader, fmtDate } from "@/components/ui";
import { AppShell, roleLabel, staffNav } from "@/components/shell";
import { GraduationReview } from "@/components/client/admin-tools";
import { getPool } from "@/lib/db";
import { graduationReviewList } from "@/lib/lifecycle";
import { requireStaff } from "@/lib/page-auth";

export const dynamic = "force-dynamic";
export const metadata = { title: "Graduation" };

export default async function Graduation() {
  const p = await requireStaff({ roles: ["admin"] });
  const list = await graduationReviewList(getPool());
  return (
    <AppShell home="/staff" nav={staffNav(p.roles)} roleLabel={roleLabel(p.roles)}>
      <PageHeader title={t("Graduation")} subtitle={t("Students in their last year ({year}). They graduate on {date}.", { year: list.academicYear, date: fmtDate(list.rolloverAt).split(",")[0]! })} />
      <div className="stack">
        <Alert kind="info" title={t("Nobody is left out.")}><p>{t("Anyone you do not mark graduates automatically on that date. Use 'Keep active' for students with backlogs: they stay active for one more year.")}</p></Alert>
        {list.items.length === 0 ? <EmptyState title={t("No students are due to graduate.")} /> : <GraduationReview items={list.items} />}
      </div>
    </AppShell>
  );
}
