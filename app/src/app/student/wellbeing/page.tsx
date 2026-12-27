import { t } from "@/i18n";
import { Alert, Card, PageHeader } from "@/components/ui";
import { AppShell, studentNav } from "@/components/shell";
import { ApiForm } from "@/components/client/api-form";
import { requireStudent } from "@/lib/page-auth";
import { EMERGENCY_NUMBER, HELP_NOW, WELLBEING, helpNowNumbers } from "@/lib/wellbeing";

export const dynamic = "force-dynamic";
export const metadata = { title: "Someone to talk to" };

/**
 * Well-being (requirements v1.1, section 7): where to get help now, and a private way to ask the fund to contact you.
 * Only the fund's owners read it. It never changes a claim or a decision.
 */
export default async function Wellbeing() {
  await requireStudent();
  return (
    <AppShell home="/student" nav={studentNav()} roleLabel={t("Student")}>
      <PageHeader title={t("Someone to talk to")} subtitle={t("If things feel hard, you do not have to manage alone.")} />
      <div className="stack">
        <Alert kind="error" title={t("If you might hurt yourself, or you are in danger now")}>
          <p>{t("Call {emergency} now, or go to the nearest hospital. Tell someone near you.", { emergency: EMERGENCY_NUMBER })}</p>
        </Alert>
        <Card title={t("Help you can call any time")}>
          <ul>{HELP_NOW.map((h) => <li key={h.phone}>{t(h.name)}: <a href={`tel:${h.phone}`}><strong>{h.phone}</strong></a>{h.alt ? <> {t("or")} <a href={`tel:${h.alt.replaceAll("-", "")}`}>{h.alt}</a></> : null}</li>)}</ul>
          <p className="muted">{t("These are trained counsellors. The fund's people are not doctors or counsellors: we listen and help you find the right support.")}</p>
        </Card>
        <Card title={t("Ask the fund to contact you")}>
          <p>{t("Only the fund's founders read this. Approvers never see it. It is not part of any claim, and it does not change any decision, for better or worse.")}</p>
          <ApiForm endpoint="/api/student/wellbeing" submitLabel={t("Send privately")} success={t("Sent. Someone will contact you soon. If you need help now, call {numbers}.", { numbers: helpNowNumbers() })} fields={[
            { name: "message", label: t("Anything you want to tell us (optional)"), type: "textarea", maxLength: WELLBEING.messageMax, hint: t("Only what you are comfortable sharing. You do not need to give medical details.") },
            { name: "contactBy", label: t("How may we contact you?"), type: "select", required: true, options: [
              { value: "phone", label: t("A phone call") }, { value: "email", label: t("An email") }, { value: "either", label: t("Either") },
            ] },
          ]} />
        </Card>
      </div>
    </AppShell>
  );
}
