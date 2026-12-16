import Link from "next/link";
import { t } from "@/i18n";
import { PageHeader } from "@/components/ui";
import { PublicFrame } from "@/components/shell";
import { ApplicationStatus } from "@/components/client/flows";

export const metadata = { title: "Check my application" };

/** For applications sent while an admin still checked each one. New students sign up at /student/signup. */
export default function Application() {
  return (
    <PublicFrame>
      <PageHeader title={t("Check my application")} subtitle={t("For students whose ID card an admin is checking.")} />
      <ApplicationStatus />
      <p style={{ marginTop: "1rem" }}>{t("New here?")} <Link href="/student/signup">{t("Create my account")}</Link></p>
    </PublicFrame>
  );
}
