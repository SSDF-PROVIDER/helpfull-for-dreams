import { t } from "@/i18n";
import { Badge, Card, DataTable, EmptyState, fmtDate } from "@/components/ui";
import { ActionButton } from "@/components/client/action-button";
import { ApiForm } from "@/components/client/api-form";
import { DownloadButton } from "@/components/client/download-button";
import { MoneyFrame, modeOptions, todayIst } from "@/components/money";
import { getPool } from "@/lib/db";
import { listDonations } from "@/lib/donations";
import { formatRupees } from "@/lib/money";
import { requireStaff } from "@/lib/page-auth";
import { listRefunds } from "@/lib/refunds";

export const dynamic = "force-dynamic";
export const metadata = { title: "Donations" };

const TONE: Record<string, "warn" | "ok" | "neutral" | "danger"> = { unconfirmed: "warn", confirmed: "ok", cancelled: "neutral", reversed: "danger" };

/** Donations to the fund's bank account: record, a second person confirms, receipts, and refunds to donors. */
export default async function Donations() {
  const p = await requireStaff({ roles: ["sponsor"] });
  const db = getPool();
  const [donations, unconfirmed, refunds] = await Promise.all([listDonations(db, p.personId, { limit: 200 }), listDonations(db, p.personId, { status: "unconfirmed", limit: 500 }), listRefunds(db)]);
  const toConfirm = unconfirmed.filter((d) => d.canConfirm);
  const toPay = refunds.filter((r) => r.status === "approved");
  return (
    <MoneyFrame p={p} current="/staff/sponsor/money/donations" title={t("Donations")} subtitle={t("Money that reached the fund's bank account. It joins the pool only when a different person confirms it, or the bank statement shows it.")}>
      {toConfirm.length > 0 ? (
        <Card title={t("For you to confirm ({n})", { n: toConfirm.length })}>
          <ul className="stack" style={{ listStyle: "none", padding: 0 }}>
            {toConfirm.map((d) => (
              <li key={d.id} className="row">
                <span><strong>{d.ref}</strong> · {d.donorName ?? t("(erased)")} · {formatRupees(d.amountPaise)} · <span className="mono">{d.bankReference}</span> · {d.receivedOn}</span>
                <ActionButton endpoint={`/api/money/donations/${d.id}/confirm`} label={t("Confirm {ref}", { ref: d.ref })} successText={t("Confirmed. It is in the pool.")} />
              </li>
            ))}
          </ul>
        </Card>
      ) : null}
      <div className="cols-2">
        <Card title={t("Record a donation")}>
          <ApiForm endpoint="/api/money/donations" submitLabel={t("Record donation")} success={t("Recorded. A different sponsor confirms it. If you are the only sponsor, confirm it yourself.")} nest={{ donor: ["name", "pan", "email", "address"] }} fields={[
            { name: "name", label: t("Donor name"), required: true, maxLength: 120 },
            { name: "amountPaise", label: t("Amount (₹)"), type: "number", rupees: true, required: true },
            { name: "mode", label: t("How it came"), type: "select", required: true, options: modeOptions() },
            { name: "bankReference", label: t("UTR or cheque number"), required: true, maxLength: 40, autoComplete: "off" },
            { name: "receivedOn", label: t("Reached the bank on"), type: "date", required: true, defaultValue: todayIst() },
            { name: "pan", label: t("Donor PAN (for an 80G receipt)"), maxLength: 10, hint: t("Optional. Needed on the receipt for a tax deduction.") },
            { name: "email", label: t("Donor email (optional)"), type: "email", maxLength: 200 },
            { name: "address", label: t("Donor address (optional)"), type: "textarea", maxLength: 300 },
          ]} />
        </Card>
        <Card title={t("Refunds to pay ({n})", { n: toPay.length })}>
          {toPay.length === 0 ? <p className="muted">{t("No approved refund is waiting to be paid.")}</p> : toPay.map((r) => (
            <div key={r.id} className="stack" style={{ marginBottom: "1rem" }}>
              <p><strong>{r.ref}</strong> · {r.donationRef} · {formatRupees(r.amountPaise)} · {r.reason}</p>
              <ApiForm endpoint={`/api/money/refunds/${r.id}/paid`} submitLabel={t("Record refund paid")} success={t("Recorded.")} fields={[
                { name: "utr", label: t("UTR"), required: true, maxLength: 40 },
                { name: "mode", label: t("Transfer mode"), type: "select", required: true, options: modeOptions() },
                { name: "paidOn", label: t("Paid on"), type: "date", required: true, defaultValue: todayIst() },
              ]} />
            </div>
          ))}
        </Card>
      </div>

      {donations.length === 0 ? <EmptyState title={t("No donations recorded yet.")} /> : (
        <DataTable caption={t("Donations, newest first")} rowKey={(r) => r.id} rows={donations} columns={[
          { header: t("Donation"), cell: (r) => <strong>{r.ref}</strong> },
          { header: t("Donor"), cell: (r) => r.donorName ?? t("(erased)") },
          { header: t("Amount"), cell: (r) => formatRupees(r.amountPaise) },
          { header: t("Reference"), cell: (r) => <><span className="mono">{r.bankReference}</span> · {r.mode.toUpperCase()} · {r.receivedOn}</> },
          { header: t("Status"), cell: (r) => <><Badge tone={TONE[r.status] ?? "neutral"}>{t(r.status)}</Badge>{r.confirmedAt ? <span className="muted"> {fmtDate(r.confirmedAt)}</span> : null}</> },
          { header: t("Actions"), cell: (r) => (
            <div className="stack">
              {r.canConfirm ? <ActionButton endpoint={`/api/money/donations/${r.id}/confirm`} label={t("Confirm {ref}", { ref: r.ref })} successText={t("Confirmed. It is in the pool.")} /> : null}
              {r.status === "unconfirmed" ? <ActionButton endpoint={`/api/money/donations/${r.id}/cancel`} label={t("Cancel (recorded by mistake)")} variant="secondary" askReason successText={t("Cancelled.")} /> : null}
              {r.status === "confirmed" ? (
                <>
                  <DownloadButton href={`/api/money/donations/${r.id}/receipt`} label={t("Receipt PDF")} filename={`${r.ref}.pdf`} />
                  <details className="more">
                    <summary>{t("Refund or reverse")}</summary>
                    <div className="stack">
                      <ApiForm endpoint={`/api/money/donations/${r.id}/refund`} submitLabel={t("Refund to the donor")} variant="secondary" success={t("Done. Above the refund limit a second sponsor approves it first.")} fields={[
                        { name: "type", label: "", type: "hidden", value: "refund" },
                        { name: "amountPaise", label: t("Amount to refund (₹)"), type: "number", rupees: true, required: true },
                        { name: "reason", label: t("Reason"), required: true, maxLength: 500 },
                      ]} />
                      <ApiForm endpoint={`/api/money/donations/${r.id}/refund`} submitLabel={t("Reverse: confirmed by mistake")} variant="danger" confirm={t("Take this donation back out of the pool?")} success={t("Done. Above the refund limit a second sponsor approves it first.")} fields={[
                        { name: "type", label: "", type: "hidden", value: "reversal" },
                        { name: "reason", label: t("What was wrong"), required: true, maxLength: 500 },
                      ]} />
                    </div>
                  </details>
                </>
              ) : null}
            </div>
          ) },
        ]} />
      )}
      {refunds.some((r) => r.status === "paid") ? (
        <DataTable caption={t("Refunds paid")} rowKey={(r) => r.id} rows={refunds.filter((r) => r.status === "paid")} columns={[
          { header: t("Refund"), cell: (r) => r.ref },
          { header: t("Donation"), cell: (r) => r.donationRef },
          { header: t("Amount"), cell: (r) => formatRupees(r.amountPaise) },
          { header: t("UTR"), cell: (r) => <span className="mono">{r.utr ?? "-"}</span> },
          { header: t("Paid on"), cell: (r) => r.paidOn ?? "-" },
          { header: t("On a statement"), cell: (r) => (r.onStatement ? t("Yes") : t("Not yet")) },
        ]} />
      ) : null}
    </MoneyFrame>
  );
}
