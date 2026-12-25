import { t } from "@/i18n";
import { Alert, Card, DataTable, LinkButton, fmtDate } from "@/components/ui";
import { ApiForm } from "@/components/client/api-form";
import { MoneyFrame } from "@/components/money";
import { getPool } from "@/lib/db";
import { formatRupees } from "@/lib/money";
import { requireStaff } from "@/lib/page-auth";
import { statementOverview } from "@/lib/statements";
import type { UnmatchedLine } from "@/lib/statements";

export const dynamic = "force-dynamic";
export const metadata = { title: "Bank statements" };

/** Upload the trust account's statement; see whether it matches the ledger; resolve the lines nothing matched. */
export default async function Statements() {
  const p = await requireStaff({ roles: ["sponsor"] });
  const s = await statementOverview(getPool());
  const r = s.reconciliation;
  const lineCols = (as: "bank_charge" | "interest") => [
    { header: t("Date"), cell: (l: UnmatchedLine) => l.date },
    { header: t("Amount"), cell: (l: UnmatchedLine) => formatRupees(l.amountPaise) },
    { header: t("Reference"), cell: (l: UnmatchedLine) => <span className="mono">{l.reference || "-"}</span> },
    { header: t("Narration"), cell: (l: UnmatchedLine) => l.narration },
    { header: t("Resolve"), cell: (l: UnmatchedLine) => (
      <details className="more">
        <summary>{as === "bank_charge" ? t("It is a bank charge") : t("It is interest")}</summary>
        <ApiForm endpoint={`/api/money/statements/lines/${l.id}/mark`} submitLabel={as === "bank_charge" ? t("Mark as bank charge") : t("Mark as interest")} variant="secondary" success={t("Recorded in the ledger.")} fields={[
          { name: "as", label: "", type: "hidden", value: as },
          { name: "note", label: t("Note"), required: true, maxLength: 500 },
        ]} />
      </details>
    ) },
  ];
  return (
    <MoneyFrame p={p} current="/staff/sponsor/money/statements" title={t("Bank statements")} subtitle={t("Upload the fund's bank account statement (the CSV from net banking). Payments, donations and returns it shows are confirmed by it.")}>
      <div className="cols-2">
        <Card title={t("Upload a statement")}>
          {s.latest ? <p className="muted">{t("Latest: up to {date}, uploaded {when} ({n} days old).", { date: s.latest.periodTo, when: fmtDate(s.latest.uploadedAt), n: s.latest.daysOld })}</p> : <p className="muted">{t("No statement uploaded yet.")}</p>}
          <ApiForm endpoint="/api/money/statements" submitLabel={t("Upload and match")} success={t("Uploaded and matched.")} fields={[
            { name: "file", label: t("Statement CSV"), type: "file", required: true, accept: ".csv,text/csv" },
          ]} />
        </Card>
        <Card title={t("Does it match the ledger?")}>
          {!r ? <p className="muted">{t("Upload a statement to check.")}</p> : (
            <>
              {r.ok ? <Alert kind="success" title={t("It matches.")} /> : <Alert kind="error" title={t("It does not match: {amount} difference.", { amount: formatRupees(r.differencePaise) })}><p>{t("Payments pause by themselves while the difference is larger than allowed.")}</p></Alert>}
              <ul>
                <li>{t("Closing balance on the statement")}: <strong>{formatRupees(r.closingBalancePaise)}</strong></li>
                <li>{t("What the ledger expects")}: <strong>{formatRupees(r.expectedBalancePaise)}</strong></li>
                <li>{t("Ledger bank figure")}: {formatRupees(r.parts.ledgerBankPaise)}</li>
                <li>{t("Payments not on the statement yet")}: {formatRupees(r.parts.paymentsNotOnStatementPaise)}</li>
                <li>{t("Donations not on the statement yet")}: {formatRupees(r.parts.donationsNotOnStatementPaise)}</li>
                <li>{t("Unmatched money in")}: {formatRupees(r.parts.unmatchedCreditsPaise)}</li>
              </ul>
            </>
          )}
        </Card>
      </div>
      <DataTable caption={t("Money out that nothing matched ({n})", { n: s.unmatchedDebits.length })} rowKey={(l) => l.id} rows={s.unmatchedDebits} empty={t("Every debit is matched.")} columns={lineCols("bank_charge")} />
      <Card title={t("Money in that nothing matched ({n})", { n: s.unmatchedCredits.length })}>
        <p className="muted">{t("A donation nobody recorded yet: record it under Donations with the same reference and it matches by itself.")}</p>
        <p><LinkButton href="/staff/sponsor/money/donations" variant="secondary">{t("Record a donation")}</LinkButton></p>
      </Card>
      <DataTable caption={t("Unmatched money in")} rowKey={(l) => l.id} rows={s.unmatchedCredits} empty={t("Every credit is matched.")} columns={lineCols("interest")} />
    </MoneyFrame>
  );
}
