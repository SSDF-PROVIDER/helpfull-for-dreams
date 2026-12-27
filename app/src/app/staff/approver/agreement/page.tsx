import { t } from "@/i18n";
import { Alert, Card, PageHeader, fmtDate } from "@/components/ui";
import { AppShell, roleLabel, staffNav } from "@/components/shell";
import { ApiForm } from "@/components/client/api-form";
import { CONFIDENTIALITY_AGREEMENTS, CURRENT_CONFIDENTIALITY, confidentialityStatus } from "@/lib/confidentiality";
import { getPool } from "@/lib/db";
import { requireStaff } from "@/lib/page-auth";
import { CONFIDENTIAL_ROLES } from "@/lib/permissions";

export const dynamic = "force-dynamic";
export const metadata = { title: "Confidentiality agreement" };

// Every approver and reviewer reads and accepts this before they can open a claim. Shown again when the wording changes.
export default async function ApproverAgreement() {
  const p = await requireStaff({ roles: [...CONFIDENTIAL_ROLES], beforeAgreement: true });
  const have = await confidentialityStatus(getPool(), p.personId);
  const accepted = have?.version === CURRENT_CONFIDENTIALITY;
  return (
    <AppShell home="/staff" nav={staffNav(p.roles)} roleLabel={roleLabel(p.roles)}>
      <PageHeader title={t("Confidentiality agreement")} subtitle={t("Please read this before you open any claim.")} />
      <Card title={t("What you agree to")}>
        <ol className="stack">{CONFIDENTIALITY_AGREEMENTS[CURRENT_CONFIDENTIALITY].map((paragraph) => <li key={paragraph}>{paragraph}</li>)}</ol>
      </Card>
      {accepted && have ? (
        <Alert kind="success" title={t("You accepted this agreement on {when}.", { when: fmtDate(have.acceptedAt) })} />
      ) : (
        <Card title={t("Accept")}>
          <ApiForm
            endpoint="/api/approver/agreement" submitLabel={t("I accept")} then="redirect" redirectTo="/staff" reset={false} refreshOnError={["stale_version"]}
            fields={[
              { name: "version", label: "", type: "hidden", value: CURRENT_CONFIDENTIALITY },
              { name: "accepted", label: t("I have read this agreement and I accept it."), type: "checkbox" },
            ]}
          />
        </Card>
      )}
    </AppShell>
  );
}
