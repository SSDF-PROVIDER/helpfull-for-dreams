import Link from "next/link";
import { t } from "@/i18n";
import { Alert, PageHeader } from "@/components/ui";
import { PublicFrame } from "@/components/shell";
import { ApiForm } from "@/components/client/api-form";

export const metadata = { title: "Sign in" };

export default async function StudentLogin({ searchParams }: { searchParams: Promise<{ reset?: string }> }) {
  const { reset } = await searchParams;
  return (
    <PublicFrame>
      <PageHeader title={t("Student sign in")} />
      <div className="stack">
        {reset ? <Alert kind="success" title={t("Your password was changed. Please sign in.")} /> : null}
        <ApiForm endpoint="/api/auth/student/login" submitLabel={t("Sign in")} then="redirect" redirectTo="/student" reset={false} fields={[
          { name: "studentId", label: t("Student ID"), required: true, autoComplete: "username" },
          { name: "password", label: t("Password"), type: "password", required: true, autoComplete: "current-password" },
        ]} />
        <p><Link href="/student/forgot">{t("I forgot my password")}</Link></p>
        <p>{t("New here?")} <Link href="/student/signup">{t("Create my account")}</Link></p>
      </div>
    </PublicFrame>
  );
}
