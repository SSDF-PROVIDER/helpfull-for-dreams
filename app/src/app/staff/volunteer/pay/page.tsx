import { t } from "@/i18n";
import { Alert, Badge, Card, EmptyState, PageHeader } from "@/components/ui";
import { AppShell, roleLabel, staffNav } from "@/components/shell";
import { ActionButton } from "@/components/client/action-button";
import { ApiForm } from "@/components/client/api-form";
import { modeOptions, todayIst } from "@/components/money";
import { getPool } from "@/lib/db";
import { formatRupees } from "@/lib/money";
import { requireStaff } from "@/lib/page-auth";
import { currentPause, dailyLimit } from "@/lib/payment-safety";
import { readyToPay } from "@/lib/payments";

export const dynamic = "force-dynamic";
export const metadata = { title: "Payments to make" };

/**
 * A volunteer's page (requirements v1.1): the approved amounts that are set aside and may be paid now, with the payee to
 * copy into net banking, and the form to record each transfer with its proof. Nothing else: no claim, no document, no
 * amount to change. A sponsor confirms each payment afterwards.
 */
export default async function VolunteerPay() {
  const p = await requireStaff({ roles: ["volunteer", "sponsor"] });
  const db = getPool();
  const [all, pause, today] = await Promise.all([readyToPay(db, p.personId), currentPause(db), dailyLimit(db)]);
  // Only what can be paid now: anything held (a bank check, a later institute date, a batch) waits for a sponsor or its day.
  const claims = all.filter((c) => c.hold === null && c.payee !== null);
  return (
    <AppShell home="/staff/volunteer/pay" nav={staffNav(p.roles)} roleLabel={roleLabel(p.roles)}>
      <PageHeader title={t("Payments to make")} subtitle={t("Each amount is approved and set aside. Pay it in net banking, then record the UTR and the bank screenshot here. A sponsor confirms it.")} />
      {pause ? <Alert kind="error" title={t("All payments are paused")}><p>{pause.reason}</p></Alert> : null}
      <Alert kind="info" title={t("Today: {used} paid of the {limit} daily limit ({left} left)", { used: formatRupees(today.usedPaise), limit: formatRupees(today.limitPaise), left: formatRupees(today.leftPaise) })} />
      {pause || claims.length === 0 ? <EmptyState title={t("Nothing to pay now.")} /> : (
        <div className="cols-2">
          {claims.map((c) => (
            <Card key={`${c.claimId}-${c.trancheNo}`} as="article">
              <h2 style={{ marginTop: 0 }}>{c.ref}: {formatRupees(c.amountPaise)}</h2>
              <p className="row">
                {c.emergency ? <Badge tone="danger">{t("Emergency: pay first")}</Badge> : null}
                {c.plan ? <Badge tone="info">{t("Part {n} of {count}", { n: c.trancheNo, count: c.plan.count })}</Badge> : c.trancheNo === 2 ? <Badge tone="info">{t("Part 2")}</Badge> : null}
                {c.beingPaidBy ? <Badge tone="warn">{c.beingPaidBy.isYou ? t("You are paying this") : t("Someone else is paying this")}</Badge> : null}
              </p>
              <dl className="stack">
                <div><dt className="muted">{t("Account holder")}</dt><dd className="mono">{c.payee!.holderName}</dd></div>
                <div><dt className="muted">{t("Account number")}</dt><dd className="mono">{c.payee!.accountNumber}</dd></div>
                <div><dt className="muted">{t("IFSC")}</dt><dd className="mono">{c.payee!.ifsc}</dd></div>
                {c.payee!.upiId ? <div><dt className="muted">{t("UPI ID")}</dt><dd className="mono">{c.payee!.upiId}</dd></div> : null}
                <div><dt className="muted">{t("Narration")}</dt><dd className="mono">SSDF {c.ref}</dd></div>
              </dl>
              {!c.beingPaidBy?.isYou ? <ActionButton endpoint={`/api/money/ready-to-pay/${c.claimId}/open`} label={t("I am paying this one")} variant="secondary" successText={t("Others now see that you are paying it.")} /> : null}
              <details className="more">
                <summary>{t("Record the payment")}</summary>
                <ApiForm endpoint="/api/money/payments" submitLabel={t("Record payment")} success={t("Recorded. A sponsor confirms it.")} fields={[
                  { name: "claimId", label: "", type: "hidden", value: c.claimId },
                  // The amount is the approved one (in the heading): it is not typed, and the server refuses any other.
                  { name: "amountPaise", label: "", type: "hidden", value: String(c.amountPaise) },
                  { name: "utr", label: t("UTR / bank reference"), required: true, maxLength: 40, autoComplete: "off" },
                  { name: "mode", label: t("Transfer mode"), type: "select", required: true, options: modeOptions() },
                  { name: "paidOn", label: t("Paid on"), type: "date", required: true, defaultValue: todayIst() },
                  { name: "fromAccount", label: t("Paid from (the fund's account)"), required: true, maxLength: 60 },
                  { name: "file", label: t("Bank screenshot (proof of the transfer)"), type: "file", accept: "image/jpeg,image/png,application/pdf", required: true },
                ]} />
              </details>
            </Card>
          ))}
        </div>
      )}
    </AppShell>
  );
}
