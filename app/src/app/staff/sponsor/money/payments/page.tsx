import { t } from "@/i18n";
import { Badge, Card, DataTable, EmptyState, fmtDate } from "@/components/ui";
import { ActionButton } from "@/components/client/action-button";
import { ApiForm } from "@/components/client/api-form";
import { ClaimLink, MoneyFrame, todayIst } from "@/components/money";
import { getPool } from "@/lib/db";
import { formatRupees } from "@/lib/money";
import { requireStaff } from "@/lib/page-auth";
import { listReturned } from "@/lib/payment-returns";
import { listPayments } from "@/lib/payments";

export const dynamic = "force-dynamic";
export const metadata = { title: "Payments" };

const TONE = { unconfirmed: "warn", confirmed: "ok", returned: "danger" } as const;
const NEW_BANK = { none: "Waiting for the student's new bank details", being_checked: "New bank details are being checked", ready: "New bank details are ready" } as const;

/** Payments made: a second person confirms each one; a typo in a UTR is corrected; a payment the bank sent back is marked. */
export default async function Payments() {
  const p = await requireStaff({ roles: ["sponsor"] });
  const db = getPool();
  const [payments, unconfirmed, returned] = await Promise.all([listPayments(db, p.personId, { limit: 200 }), listPayments(db, p.personId, { status: "unconfirmed", limit: 500 }), listReturned(db)]);
  const toConfirm = unconfirmed.filter((x) => x.canConfirm); // all unconfirmed, not only those among the newest
  return (
    <MoneyFrame p={p} current="/staff/sponsor/money/payments" title={t("Payments")} subtitle={t("Confirm the payments another sponsor made, once you see the money left the fund's bank account.")}>
      <Card title={t("For you to confirm ({n})", { n: toConfirm.length })}>
        {toConfirm.length === 0 ? <p className="muted">{t("Nothing for you to confirm.")}</p> : (
          <ul className="stack" style={{ listStyle: "none", padding: 0 }}>
            {toConfirm.map((x) => (
              <li key={x.id} className="row">
                <span><strong>{x.ref}</strong> · <ClaimLink id={x.claimId} refText={t("claim")} /> · {formatRupees(x.amountPaise)} · {x.mode.toUpperCase()} <span className="mono">{x.utr}</span> · {x.paidOn}</span>
                <ActionButton endpoint={`/api/money/payments/${x.id}/confirm`} label={t("Confirm {ref}", { ref: x.ref })} successText={t("Confirmed.")} />
              </li>
            ))}
          </ul>
        )}
      </Card>

      {returned.length > 0 ? (
        <Card title={t("Sent back by the bank ({n})", { n: returned.length })}>
          <ul className="stack" style={{ listStyle: "none", padding: 0 }}>
            {returned.map((r) => (
              <li key={r.claimId} className="stack">
                <span><ClaimLink id={r.claimId} refText={r.ref} /> · {r.paymentRef} · {t("returned on {date}", { date: r.returnedOn })} · {r.reason} <Badge tone={r.newBankDetails === "ready" ? "ok" : "warn"}>{t(NEW_BANK[r.newBankDetails])}</Badge></span>
                <ActionButton endpoint={`/api/money/returned/${r.claimId}/retry`} label={t("The same account can be paid again")} variant="secondary" askReason reasonField="note" reasonLabel={t("What the bank said")} successText={t("Ready to pay again.")} />
              </li>
            ))}
          </ul>
        </Card>
      ) : null}

      {payments.length === 0 ? <EmptyState title={t("No payments yet.")} /> : (
        <DataTable caption={t("All payments, newest first")} rowKey={(r) => r.id} rows={payments} columns={[
          { header: t("Payment"), cell: (r) => <><strong>{r.ref}</strong>{r.trancheNo > 1 ? <> <Badge tone="info">{t("Part {n}", { n: r.trancheNo })}</Badge></> : null}</> },
          { header: t("Claim"), cell: (r) => <ClaimLink id={r.claimId} refText={t("open")} /> },
          { header: t("Amount"), cell: (r) => formatRupees(r.amountPaise) },
          { header: t("UTR"), cell: (r) => <span className="mono">{r.utr}</span> },
          { header: t("Paid on"), cell: (r) => `${r.paidOn} · ${r.mode.toUpperCase()}` },
          { header: t("Status"), cell: (r) => <Badge tone={TONE[r.status]}>{t(r.status)}</Badge> },
          { header: t("Confirmed"), cell: (r) => (r.confirmedAt ? `${fmtDate(r.confirmedAt)}${r.confirmedVia === "statement" ? ` (${t("statement")})` : ""}` : "-") },
          { header: t("Actions"), cell: (r) => r.status === "returned" ? "-" : (
            <details className="more">
              <summary>{t("Correct or mark returned")}</summary>
              <div className="stack">
                <ApiForm endpoint={`/api/money/payments/${r.id}/utr`} submitLabel={t("Correct the UTR")} variant="secondary" success={t("UTR corrected.")} fields={[
                  { name: "utr", label: t("Correct UTR"), required: true, maxLength: 40, defaultValue: r.utr },
                  { name: "reason", label: t("What was wrong"), required: true, maxLength: 500 },
                ]} />
                <ApiForm endpoint={`/api/money/payments/${r.id}/return`} submitLabel={t("The bank sent it back")} variant="danger" confirm={t("Mark this payment as returned by the bank?")} success={t("Marked returned. The student is asked for new bank details.")} fields={[
                  { name: "returnedOn", label: t("Returned on"), type: "date", required: true, defaultValue: todayIst() },
                  { name: "reason", label: t("Reason the bank gave"), required: true, maxLength: 500 },
                ]} />
              </div>
            </details>
          ) },
        ]} />
      )}
    </MoneyFrame>
  );
}
