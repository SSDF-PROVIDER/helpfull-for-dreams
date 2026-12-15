import { t } from "@/i18n";
import { Alert, Card, PageHeader, fmtDate } from "@/components/ui";
import { AppShell, studentNav } from "@/components/shell";
import { ActionButton } from "@/components/client/action-button";
import { DownloadButton } from "@/components/client/download-button";
import { getPool } from "@/lib/db";
import { requireStudent } from "@/lib/page-auth";
import { ERASURE_GRACE_DAYS, erasureState } from "@/lib/privacy";

export const dynamic = "force-dynamic";
export const metadata = { title: "Privacy" };

export default async function StudentPrivacy() {
  const p = await requireStudent();
  const s = await erasureState(getPool(), p.personId);
  return (
    <AppShell home="/student" nav={studentNav()} roleLabel={t("Student")}>
      <PageHeader title={t("Privacy")} subtitle={t("What the fund holds about you, and how to have it erased.")} />
      <div className="stack">
        <Card title={t("Download my data")}>
          <p>{t("Your details, bank account (last 4 digits), claims, payments, help requests and what you agreed to. Ready at once.")}</p>
          {/* saved from this page, never opened in its place: the installed app has no back button */}
          <div className="row">
            <DownloadButton href="/api/student/privacy/data?format=pdf" label={t("Download as PDF")} filename="my-data.pdf" />
            <DownloadButton href="/api/student/privacy/data?format=json" label={t("Download as JSON")} filename="my-data.json" />
          </div>
        </Card>
        <Card title={t("Erase my details")}>
          <p>{t("Your name, contact details, bank details and documents are erased for good, and your account is closed. The fund must keep its claim and payment records for {years} years after your last claim closes, so erasure happens only after that, and only once all your claims are closed.", { years: s.check.keepYears })}</p>
          {s.check.blockers.length > 0 ? (
            <Alert kind="info" title={t("Before your details can be erased")}><ul>{s.check.blockers.map((b) => <li key={b}>{t(b)}</li>)}</ul></Alert>
          ) : null}
          {s.request ? (
            <>
              <Alert kind="warning" title={t("You asked for erasure on {when}.", { when: fmtDate(s.request.requestedAt) })}>
                <p>{s.carriedOutFrom ? t("It will be carried out on or after {date}.", { date: fmtDate(s.carriedOutFrom) }) : t("It will be carried out once the above is done and the keeping period has passed.")}</p>
              </Alert>
              <ActionButton endpoint="/api/student/privacy/erasure/cancel" label={t("Cancel my erasure request")} variant="secondary" successText={t("Your request was cancelled.")} />
            </>
          ) : (
            <>
              <p className="muted">{s.carriedOutFrom ? t("If you ask now, it is carried out on or after {date}. You can cancel until then.", { date: fmtDate(s.carriedOutFrom) }) : t("You can ask now; it waits until it can be carried out, and you can cancel until then.")} {t("There are always at least {days} days to change your mind.", { days: ERASURE_GRACE_DAYS })}</p>
              <ActionButton endpoint="/api/student/privacy/erasure" label={t("Ask for my details to be erased")} variant="danger" confirm={t("Ask for your details to be erased? Once carried out it cannot be undone and your account is closed.")} successText={t("Your request was recorded.")} />
            </>
          )}
        </Card>
      </div>
    </AppShell>
  );
}
