import { t } from "@/i18n";
import { Card, PageHeader, Stat } from "@/components/ui";
import { redirect } from "next/navigation";
import { AppShell, roleLabel, staffNav, staffStart } from "@/components/shell";
import { getPool } from "@/lib/db";
import { requireStaff } from "@/lib/page-auth";
import { adminSummary } from "@/lib/students-admin";
import { graduationReviewList } from "@/lib/lifecycle";
import { listPendingApprovals } from "@/lib/staff-admin";
import { currentRuleSet } from "@/lib/settings";

export const dynamic = "force-dynamic";
export const metadata = { title: "Home" };

export default async function StaffHome() {
  const p = await requireStaff();
  // A sponsor (and the owner, who is always a sponsor) starts on Money; an approver on their claims.
  const start = staffStart(p.roles);
  if (start !== "/staff") redirect(start);
  const db = getPool();
  const waiting = (await listPendingApprovals(db, p.personId)).length;
  const isAdmin = p.roles.includes("admin"), isOwner = p.roles.includes("owner");
  const sum = isAdmin ? await adminSummary(db) : null;
  const grad = isAdmin ? (await graduationReviewList(db)).items.length : 0;
  const rules = isOwner || p.roles.includes("sponsor") ? await currentRuleSet(db) : null;
  return (
    <AppShell home="/staff" nav={staffNav(p.roles)} roleLabel={roleLabel(p.roles)}>
      <PageHeader title={t("Welcome")} subtitle={t("Here is what needs you.")} />
      <div className="grid">
        <Stat value={waiting} label={t("requests waiting for you")} href="/staff/approvals" />
        {p.roles.includes("sponsor") ? <Stat value={t("Money")} label={t("the pool, payments and donations")} href="/staff/sponsor/money" /> : null}
        {sum ? <>
          <Stat value={sum.fallbackWaiting} label={t("ID cards waiting for you")} href="/staff/admin/fallback" />
          <Stat value={sum.recoveryWaiting} label={t("lost-access requests")} href="/staff/admin/recovery" />
          <Stat value={grad} label={t("students due to graduate")} href="/staff/admin/graduation" />
        </> : null}
        {rules ? <Stat value={rules.version} label={t("version of the rules in force")} /> : null}
      </div>
      {sum ? (
        <Card title={t("Students")}>
          <ul>{Object.entries(sum.students).map(([status, n]) => <li key={status}>{status.replace("_", " ")}: <strong>{n}</strong></li>)}</ul>
        </Card>
      ) : null}
    </AppShell>
  );
}
