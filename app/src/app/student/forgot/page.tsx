import { t } from "@/i18n";
import { PageHeader } from "@/components/ui";
import { PublicFrame } from "@/components/shell";
import { ForgotPassword } from "@/components/client/flows";

export const metadata = { title: "Forgot password" };

export default function Forgot() {
  return (
    <PublicFrame>
      <PageHeader title={t("Forgot my password")} subtitle={t("We will send a code to your email.")} />
      <ForgotPassword />
    </PublicFrame>
  );
}
