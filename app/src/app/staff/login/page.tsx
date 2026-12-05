import { t } from "@/i18n";
import { Alert, PageHeader } from "@/components/ui";
import { PublicFrame } from "@/components/shell";
import { ApiForm } from "@/components/client/api-form";

export const metadata = { title: "Staff sign in" };

export default async function StaffLogin({ searchParams }: { searchParams: Promise<{ ready?: string }> }) {
  const { ready } = await searchParams;
  return (
    <PublicFrame>
      <PageHeader title={t("Staff sign in")} subtitle={t("You need your password and the code from your authenticator app.")} />
      <div className="stack">
        {ready ? <Alert kind="success" title={t("Your account is ready. Please sign in.")} /> : null}
        <ApiForm endpoint="/api/auth/staff/login" submitLabel={t("Sign in")} then="redirect" redirectTo="/staff" reset={false} fields={[
          { name: "email", label: t("Email"), type: "email", required: true, autoComplete: "username" },
          { name: "password", label: t("Password"), type: "password", required: true, autoComplete: "current-password" },
          { name: "totp", label: t("Authenticator code"), required: true, inputMode: "numeric", autoComplete: "one-time-code", pattern: "[0-9]{6}", maxLength: 6, hint: t("The 6 digits shown in your authenticator app.") },
        ]} />
      </div>
    </PublicFrame>
  );
}
