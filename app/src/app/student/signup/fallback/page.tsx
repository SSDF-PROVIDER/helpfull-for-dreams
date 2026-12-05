import { t } from "@/i18n";
import { Card, PageHeader } from "@/components/ui";
import { PublicFrame } from "@/components/shell";
import { ApplicationStatus, FallbackSignup } from "@/components/client/flows";

export const metadata = { title: "Send my proof" };

export default function Fallback() {
  return (
    <PublicFrame>
      <PageHeader title={t("Not on the college list?")} subtitle={t("Send a photo of your college ID card, marksheet, fee receipt or bonafide certificate. An admin will check it.")} />
      <div className="stack">
        <FallbackSignup />
        <Card title={t("Check my application")}><div id="status"><ApplicationStatus /></div></Card>
      </div>
    </PublicFrame>
  );
}
