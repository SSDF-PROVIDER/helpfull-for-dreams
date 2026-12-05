import { t } from "@/i18n";
import { Alert, PageHeader } from "@/components/ui";
import { PublicFrame } from "@/components/shell";
import { ReportChange } from "@/components/client/flows";

export const metadata = { title: "Report a change" };

// The link in the alert sent to the OLD mobile number and email: "Not you? Report".
export default async function Report({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return (
    <PublicFrame>
      <PageHeader title={t("Was this change you?")} subtitle={t("Someone asked to change a detail on your SSDF account.")} />
      <div className="stack">
        <Alert kind="warning" title={t("If it was not you, stop it now.")}><p>{t("We will cancel the change, sign your account out everywhere, and ask you to set a new password. If it was you, you can simply close this page.")}</p></Alert>
        <ReportChange token={token} />
      </div>
    </PublicFrame>
  );
}
