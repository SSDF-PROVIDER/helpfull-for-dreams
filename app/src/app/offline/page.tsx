import { t } from "@/i18n";
import { Alert, LinkButton, PageHeader } from "@/components/ui";
import { PublicFrame } from "@/components/shell";

export const metadata = { title: "Offline" };

// Shown by the service worker when the phone has no connection.
export default function Offline() {
  return (
    <PublicFrame contact={false}>
      <PageHeader title={t("Offline")} />
      <Alert kind="warning" title={t("You are offline")}>
        <p>{t("SSDF needs a connection to show your information safely. Please check your internet and try again.")}</p>
      </Alert>
      <p><LinkButton href="/" variant="secondary">{t("Try again")}</LinkButton></p>
    </PublicFrame>
  );
}
