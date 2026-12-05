import { redirect } from "next/navigation";
import { t } from "@/i18n";
import { Card, LinkButton } from "@/components/ui";
import { PublicFrame } from "@/components/shell";
import { currentPrincipal, isStaff } from "@/lib/page-auth";

export const dynamic = "force-dynamic";

export default async function Home() {
  const p = await currentPrincipal();
  if (p) redirect(isStaff(p) ? "/staff" : "/student");
  return (
    <PublicFrame>
      <div className="page-header">
        <h1>{t("SSDF Student Welfare Fund")}</h1>
        <p>{t("Small amounts to help students of the college with travel, fees, books, health and emergencies, funded by alumni.")}</p>
      </div>
      <div className="stack">
        <Card title={t("I am a student")}>
          <div className="stack">
            <LinkButton href="/student/signup" block>{t("Create my account")}</LinkButton>
            <LinkButton href="/student/login" variant="secondary" block>{t("Sign in")}</LinkButton>
          </div>
        </Card>
        <Card title={t("I help run the fund")}>
          <LinkButton href="/staff/login" variant="secondary" block>{t("Staff sign in")}</LinkButton>
        </Card>
      </div>
    </PublicFrame>
  );
}
