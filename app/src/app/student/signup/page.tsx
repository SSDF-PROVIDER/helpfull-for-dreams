import Link from "next/link";
import { t } from "@/i18n";
import { PageHeader } from "@/components/ui";
import { PublicFrame } from "@/components/shell";
import { StudentSignup } from "@/components/client/flows";

export const metadata = { title: "Create my account" };

export default function Signup() {
  return (
    <PublicFrame>
      <PageHeader title={t("Create my account")} subtitle={t("Your details are checked against the college's list, so you are active in a minute.")} />
      <StudentSignup />
      <p style={{ marginTop: "1rem" }}>{t("Already have an account?")} <Link href="/student/login">{t("Sign in")}</Link></p>
    </PublicFrame>
  );
}
