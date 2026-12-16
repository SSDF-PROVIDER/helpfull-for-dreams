import { t } from "@/i18n";
import { Alert, Badge, Card, PageHeader, fmtDate } from "@/components/ui";
import { AppShell, studentNav } from "@/components/shell";
import { ProofImage } from "@/components/client/admin-tools";
import { ApiForm } from "@/components/client/api-form";
import { DownloadButton } from "@/components/client/download-button";
import { myBankDetails } from "@/lib/bank";
import { hasPendingContactChange } from "@/lib/contact";
import { getPool } from "@/lib/db";
import { signupRecord } from "@/lib/fallback";
import { studentClaimState } from "@/lib/lifecycle";
import { requireStudent } from "@/lib/page-auth";
import { getFields } from "@/lib/personal-data";

export const dynamic = "force-dynamic";
export const metadata = { title: "Profile" };

/** Shows only the start and end of a contact detail, so a glance over the shoulder gives nothing away. */
const mask = (v: string | null | undefined) => {
  if (!v) return "-";
  const at = v.indexOf("@");
  if (at > 0) return `${v.slice(0, Math.min(2, at))}•••${v.slice(at)}`;
  return `•••••${v.slice(-4)}`;
};
const BANK_STATUS: Record<string, string> = { otp_pending: "Waiting for your code", pending_check: "Being checked by the fund", review: "Being checked by the fund", verified: "Verified", rejected: "Not accepted" };

/** The student's own details: read-only identity, contact details and bank account (changed only by them, with a code and a 48 hour wait). */
export default async function Profile() {
  const p = await requireStudent();
  const db = getPool();
  const [f, state, bank, contactPending, signup] = await Promise.all([
    getFields(db, p.personId, ["name", "student_id", "mobile", "email"]), studentClaimState(db, p.personId), myBankDetails(db, p.personId), hasPendingContactChange(db, p.personId), signupRecord(db, p.personId),
  ]);
  const bankWaitingCode = bank.inProgress?.status === "otp_pending";
  return (
    <AppShell home="/student" nav={studentNav()} roleLabel={t("Student")}>
      <PageHeader title={t("Profile")} subtitle={t("Your details, your contact details and the bank account the fund pays into.")} />
      <div className="stack">
        <div className="cols-2">
          <Card title={t("About you")}>
            <dl className="stack">
              <div><dt className="muted">{t("Name")}</dt><dd>{f.name ?? "-"}</dd></div>
              <div><dt className="muted">{t("Student ID")}</dt><dd className="mono">{f.student_id ?? "-"}</dd></div>
              {signup ? <div><dt className="muted">{t("Passing year")}</dt><dd>{signup.passingYear}</dd></div> : null}
              {signup ? <div><dt className="muted">{t("Joined")}</dt><dd>{fmtDate(signup.joinedAt)}</dd></div> : null}
              <div><dt className="muted">{t("Status")}</dt><dd>{t(state.status)}</dd></div>
            </dl>
            <p className="muted">{t("Something wrong here? Ask the college office (admin) to correct it, through a help request.")}</p>
          </Card>
          <Card title={t("Contact details")}>
            <dl className="stack">
              <div><dt className="muted">{t("Email")}</dt><dd>{mask(f.email)}</dd></div>
              <div><dt className="muted">{t("Mobile")}</dt><dd>{mask(f.mobile)}</dd></div>
            </dl>
            {contactPending ? <Alert kind="info" title={t("A change is in progress. It applies 48 hours after you confirmed the code, and we told your old email so you can stop it if it was not you.")} /> : null}
            <details className="more">
              <summary>{t("Change my email or mobile")}</summary>
              <ApiForm endpoint="/api/account/contact/change" submitLabel={t("Send me a code")} success={t("A code was sent to the new address. Enter it below.")} notDone={{
                rate_limited: t("Too many codes were asked for. Please try again later."),
                open_request: t("A change is already in progress. Enter the code you were sent, or wait until it applies."),
                same_value: t("That is already your email or mobile."),
              }} fields={[
                { name: "field", label: t("What to change"), type: "select", required: true, options: [{ value: "email", label: t("Email") }, { value: "mobile", label: t("Mobile") }] },
                { name: "newValue", label: t("New email or mobile"), required: true, maxLength: 200, autoComplete: "off" },
              ]} />
              <ApiForm endpoint="/api/account/contact/verify" submitLabel={t("Confirm the change")} success={t("Confirmed. It applies in 48 hours.")} fields={[
                { name: "code", label: t("Code"), required: true, inputMode: "numeric", autoComplete: "one-time-code", maxLength: 10 },
              ]} />
            </details>
          </Card>
        </div>

        {signup?.card ? (
          <Card title={t("My ID card")}>
            <p>{t("The photo you sent when you signed up.")} <span className="muted">{t("It is deleted 90 days after you joined, once your bank account has been checked, and after a year at the latest.")}</span></p>
            {signup.card.scanStatus !== "clean" ? <Alert kind="info" title={t("The file is being checked for viruses. You can open it in a few minutes.")} />
              : signup.card.mime === "application/pdf" ? <DownloadButton href="/api/student/id-card" label={t("Download my ID card")} filename="my-id-card.pdf" />
                : <ProofImage url="/api/student/id-card" own={{ show: t("Show my ID card"), alt: t("Your college ID card") }} />}
          </Card>
        ) : null}

        <Card title={t("Bank account")}>
          {bank.current ? (
            <p>{t("Paid into the account ending {last4} ({ifsc}).", { last4: bank.current.last4, ifsc: bank.current.ifsc })} <Badge tone={bank.payable ? "ok" : "warn"}>{bank.payable ? t("Ready for payments") : t("Not yet usable")}</Badge>
              {bank.current.effectiveFrom && new Date(bank.current.effectiveFrom) > new Date() ? <span className="muted"> {t("Usable from {when}", { when: fmtDate(bank.current.effectiveFrom) })}</span> : null}</p>
          ) : <Alert kind="warning" title={t("Add your bank account so the fund can pay you.")} />}
          {bank.inProgress ? (
            <Alert kind={bank.inProgress.status === "rejected" ? "error" : "info"} title={t("New account ending {last4}: {status}", { last4: bank.inProgress.last4, status: t(BANK_STATUS[bank.inProgress.status] ?? bank.inProgress.status) })}>
              {bank.inProgress.note ? <p>{bank.inProgress.note}</p> : null}
            </Alert>
          ) : null}
          {bankWaitingCode ? (
            <ApiForm endpoint="/api/student/bank/verify" submitLabel={t("Confirm with the code")} success={t("Confirmed. The fund checks it, and it can be used 48 hours later at the earliest.")} fields={[
              { name: "code", label: t("Code we sent you"), required: true, inputMode: "numeric", autoComplete: "one-time-code", maxLength: 10 },
            ]} />
          ) : null}
          <details className="more" open={!bank.current && !bank.inProgress}>
            <summary>{bank.current ? t("Change my bank account") : t("Add my bank account")}</summary>
            <p className="muted">{t("The account should be in your own name. Add a photo of the passbook's first page or a cancelled cheque. A change needs a code and waits 48 hours, and we tell you by email, so nobody else can redirect your money.")}</p>
            <ApiForm endpoint="/api/student/bank" submitLabel={t("Send bank details")} success={t("Sent. If we sent you a code, enter it above.")} fields={[
              { name: "holderName", label: t("Account holder name (as in the bank)"), required: true, maxLength: 120 },
              { name: "accountNumber", label: t("Account number"), required: true, inputMode: "numeric", maxLength: 20, autoComplete: "off" },
              { name: "ifsc", label: t("IFSC"), required: true, maxLength: 11, hint: t("11 characters, on your passbook or cheque.") },
              { name: "upiId", label: t("UPI ID (optional)"), maxLength: 100 },
              { name: "file", label: t("Passbook first page or cancelled cheque"), type: "file", required: true },
            ]} />
          </details>
        </Card>
      </div>
    </AppShell>
  );
}
