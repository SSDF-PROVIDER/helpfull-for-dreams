import Link from "next/link";
import { t } from "@/i18n";
import { PageHeader } from "@/components/ui";
import { PublicFrame } from "@/components/shell";
import { StudentSignup } from "@/components/client/flows";

export const metadata = { title: "Create my account" };

export default function Signup() {
  return (
    <PublicFrame>
      <PageHeader title={t("Create my account")} subtitle={t("Have your college ID card ready. Your account opens as soon as you enter the code we email you.")} />
      <StudentSignup />
      <p style={{ marginTop: "1rem" }}>{t("Already have an account?")} <Link href="/student/login">{t("Sign in")}</Link></p>
    </PublicFrame>
  );
}
