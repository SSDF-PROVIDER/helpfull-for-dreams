import { t } from "@/i18n";
import { Alert, PageHeader } from "@/components/ui";
import { PublicFrame } from "@/components/shell";
import { AcceptInvite } from "@/components/client/flows";

export const metadata = { title: "Set up your account" };

export default async function Accept({ searchParams }: { searchParams: Promise<{ token?: string }> }) {
  const { token } = await searchParams;
  return (
    <PublicFrame>
      <PageHeader title={t("Set up your staff account")} subtitle={t("You were invited to help run SSDF.")} />
      {token ? <AcceptInvite token={token} /> : <Alert kind="error" title={t("This invite link is not complete. Please use the whole link you were sent.")} />}
    </PublicFrame>
  );
}
