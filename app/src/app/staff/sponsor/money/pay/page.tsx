import { t } from "@/i18n";
import { Alert, Badge, Card, EmptyState } from "@/components/ui";
import { ActionButton } from "@/components/client/action-button";
import { ApiForm } from "@/components/client/api-form";
import { BatchMaker } from "@/components/client/batch-maker";
import { ClaimLink, MoneyFrame, modeOptions, todayIst } from "@/components/money";
import { getPool } from "@/lib/db";
import { formatRupees } from "@/lib/money";
import { requireStaff } from "@/lib/page-auth";
import { BATCH_FORMATS, BATCH_MODES } from "@/lib/payment-batches";
import { currentPause, dailyLimit } from "@/lib/payment-safety";
import { readyToPay } from "@/lib/payments";

export const dynamic = "force-dynamic";
export const metadata = { title: "Ready to pay" };

/** Claims to pay now, Emergency first, with the verified payee to copy into net banking; record each payment, or make a bank batch. */
export default async function ReadyToPay() {
  const p = await requireStaff({ roles: ["sponsor"] });
  const db = getPool();
  const [claims, pause, today] = await Promise.all([readyToPay(db, p.personId), currentPause(db), dailyLimit(db)]);
  const payable = claims.filter((c) => c.hold === null && c.payee !== null);
  return (
    <MoneyFrame p={p} current="/staff/sponsor/money/pay" title={t("Ready to pay")} subtitle={t("Pay in net banking, then record the UTR here. A different sponsor confirms each payment.")}>
      {pause ? <Alert kind="error" title={t("All payments are paused")}><p>{pause.reason}</p></Alert> : null}
      <Alert kind="info" title={t("Today: {used} paid of the {limit} daily limit ({left} left)", { used: formatRupees(today.usedPaise), limit: formatRupees(today.limitPaise), left: formatRupees(today.leftPaise) })} />
      {claims.length === 0 ? <EmptyState title={t("Nothing is ready to pay.")} /> : (
        <div className="cols-2">
          {claims.map((c) => (
            <Card key={`${c.claimId}-${c.trancheNo}`} as="article">
              <h2 style={{ marginTop: 0 }}><ClaimLink id={c.claimId} refText={c.ref} />: {formatRupees(c.amountPaise)}</h2>
              <p className="row">
                {c.emergency ? <Badge tone="danger">{t("Emergency")}</Badge> : null}
                {c.plan ? <Badge tone="info">{t("Part {n} of {count}, institute date {date}", { n: c.trancheNo, count: c.plan.count, date: c.plan.dueOn })}</Badge> : c.trancheNo === 2 ? <Badge tone="info">{t("Part 2")}</Badge> : null}
                {c.beingPaidBy ? <Badge tone="warn">{c.beingPaidBy.isYou ? t("You are paying this") : t("Someone else is paying this")}</Badge> : null}
              </p>
              {c.hold ? <Alert kind="warning" title={c.hold} /> : null}
              {c.payee ? (
                <dl className="stack">
                  <div><dt className="muted">{t("Account holder")}</dt><dd className="mono">{c.payee.holderName}</dd></div>
                  <div><dt className="muted">{t("Account number")}</dt><dd className="mono">{c.payee.accountNumber}</dd></div>
                  <div><dt className="muted">{t("IFSC")}</dt><dd className="mono">{c.payee.ifsc}</dd></div>
                  {c.payee.upiId ? <div><dt className="muted">{t("UPI ID")}</dt><dd className="mono">{c.payee.upiId}</dd></div> : null}
                </dl>
              ) : null}
              <div className="row">
                {!c.beingPaidBy?.isYou && c.hold === null ? <ActionButton endpoint={`/api/money/ready-to-pay/${c.claimId}/open`} label={t("I am paying this one")} variant="secondary" successText={t("Others now see that you are paying it.")} /> : null}
                {c.holdCode === "account_hold" ? <ActionButton endpoint={`/api/money/ready-to-pay/${c.claimId}/review-hold`} label={t("I checked this account: allow payment")} variant="secondary" askReason reasonField="note" reasonLabel={t("What you checked")} successText={t("Allowed.")} /> : null}
              </div>
              {c.hold === null && c.payee ? (
                <details className="more">
                  <summary>{t("Record the payment")}</summary>
                  <ApiForm endpoint="/api/money/payments" submitLabel={t("Record payment")} success={t("Recorded. A different sponsor confirms it. If you are the only sponsor, confirm it yourself.")} fields={[
                    { name: "claimId", label: "", type: "hidden", value: c.claimId },
                    { name: "amountPaise", label: t("Amount paid (₹)"), type: "number", rupees: true, required: true, defaultValue: String(c.amountPaise / 100) },
                    { name: "utr", label: t("UTR / bank reference"), required: true, maxLength: 40, autoComplete: "off" },
                    { name: "mode", label: t("Transfer mode"), type: "select", required: true, options: modeOptions() },
                    { name: "paidOn", label: t("Paid on"), type: "date", required: true, defaultValue: todayIst() },
                    { name: "fromAccount", label: t("Paid from (the fund's account)"), required: true, maxLength: 60 },
                    { name: "file", label: t("Bank screenshot (optional)"), type: "file", accept: "image/jpeg,image/png,application/pdf" },
                  ]} />
                </details>
              ) : null}
            </Card>
          ))}
        </div>
      )}
      {claims.length > 0 ? ( // kept while anything is listed, so a new batch's Download stays after the page refreshes
        <Card title={t("Pay several at once: bank batch")}>
          <p className="muted">{t("Make one file for your bank's bulk upload. Each claim in it stays reserved until you record its payment or cancel its line.")}</p>
          <BatchMaker modes={BATCH_MODES} formats={Object.entries(BATCH_FORMATS).map(([id, f]) => ({ id, description: f.description }))}
            claims={payable.map((c) => ({ claimId: c.claimId, ref: c.ref, amountPaise: c.amountPaise, emergency: c.emergency, last4: c.payee!.last4 }))} />
        </Card>
      ) : <p><a href="/staff/sponsor/money/batches">{t("See the bank batches already made")}</a></p>}
    </MoneyFrame>
  );
}
