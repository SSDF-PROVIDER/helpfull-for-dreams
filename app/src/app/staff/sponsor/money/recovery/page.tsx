import { t } from "@/i18n";
import { Badge, Card, DataTable, EmptyState, fmtDate } from "@/components/ui";
import { ActionButton } from "@/components/client/action-button";
import { ClaimLink, MoneyFrame } from "@/components/money";
import { spentLessToDecide } from "@/lib/bill-checks";
import { getPool } from "@/lib/db";
import { formatRupees } from "@/lib/money";
import { requireStaff } from "@/lib/page-auth";
import { listUnaccounted } from "@/lib/recovery";
import { listStudentReturns } from "@/lib/student-returns";

export const dynamic = "force-dynamic";
export const metadata = { title: "Money to recover" };

const RET_TONE: Record<string, "warn" | "ok" | "neutral"> = { unconfirmed: "warn", confirmed: "ok", cancelled: "neutral" };

/**
 * Money students still hold: an advance whose bill was less than paid, and claims past day 45 with nothing accounted
 * for (return, deduct from the next payment, or write off with a second sponsor). And the returns students sent.
 */
export default async function Recovery() {
  const p = await requireStaff({ roles: ["sponsor"] });
  const db = getPool();
  const [spentLess, unaccounted, returns, unconfirmed] = await Promise.all([spentLessToDecide(db), listUnaccounted(db), listStudentReturns(db, p.personId, { limit: 200 }), listStudentReturns(db, p.personId, { status: "unconfirmed", limit: 500 })]);
  const toConfirm = unconfirmed.filter((r) => r.canConfirm);
  return (
    <MoneyFrame p={p} current="/staff/sponsor/money/recovery" title={t("Money to recover")} subtitle={t("Decide how unused or unaccounted money comes back, and confirm the returns students send.")}>
      <Card title={t("Returns for you to confirm ({n})", { n: toConfirm.length })}>
        {toConfirm.length === 0 ? <p className="muted">{t("Nothing for you to confirm.")}</p> : (
          <ul className="stack" style={{ listStyle: "none", padding: 0 }}>
            {toConfirm.map((r) => (
              <li key={r.id} className="stack">
                <span><strong>{r.ref}</strong> · <ClaimLink id={r.claimId} refText={r.claimRef} /> · {formatRupees(r.amountPaise)} · {r.mode.toUpperCase()} <span className="mono">{r.utr}</span> · {r.paidOn}</span>
                <div className="row">
                  <ActionButton endpoint={`/api/money/returns/${r.id}/confirm`} label={t("Confirm {ref} arrived", { ref: r.ref })} successText={t("Confirmed. The money is back in the pool.")} />
                  <ActionButton endpoint={`/api/money/returns/${r.id}/cancel`} label={t("It never arrived")} variant="secondary" askReason successText={t("Cancelled.")} />
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title={t("Bill less than paid: how should the rest come back? ({n})", { n: spentLess.length })}>
        {spentLess.length === 0 ? <p className="muted">{t("Nothing to decide.")}</p> : (
          <ul className="stack" style={{ listStyle: "none", padding: 0 }}>
            {spentLess.map((c) => (
              <li key={c.claimId} className="stack">
                <span><ClaimLink id={c.claimId} refText={c.ref} /> · {t("paid {paid}, bill {bill}, {unused} unused", { paid: formatRupees(c.paidPaise), bill: formatRupees(c.billPaise), unused: formatRupees(c.unusedPaise) })}</span>
                <div className="row">
                  <ActionButton endpoint={`/api/money/claims/${c.claimId}/recovery`} body={{ method: "return" }} label={t("Ask the student to return it")} variant="secondary" successText={t("The student is asked to return it.")} />
                  <ActionButton endpoint={`/api/money/claims/${c.claimId}/recovery`} body={{ method: "deduct" }} label={t("Deduct from their next payment")} variant="secondary" successText={t("It will be deducted.")} />
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {unaccounted.length === 0 ? <EmptyState title={t("No claim has money unaccounted for past day 45.")} /> : (
        <DataTable caption={t("Not accounted for after day 45, oldest first")} rowKey={(r) => r.claimId} rows={unaccounted} columns={[
          { header: t("Claim"), cell: (r) => <ClaimLink id={r.claimId} refText={r.ref} /> },
          { header: t("Missing"), cell: (r) => (r.kind === "bill" ? t("Bill") : t("Completion proof")) },
          { header: t("Amount"), cell: (r) => formatRupees(r.amountPaise) },
          { header: t("Since"), cell: (r) => fmtDate(r.dayZero) },
          { header: t("Decide"), cell: (r) => r.writeOffPending ? <Badge tone="warn">{t("Write-off waiting for a second sponsor")}</Badge> : (
            <div className="stack">
              <ActionButton endpoint={`/api/money/claims/${r.claimId}/unaccounted`} body={{ method: "return" }} label={t("Ask for it back")} variant="secondary" successText={t("The student is asked to return it.")} />
              {r.canDeduct ? <ActionButton endpoint={`/api/money/claims/${r.claimId}/unaccounted`} body={{ method: "deduct" }} label={t("Deduct from next payment")} variant="secondary" successText={t("It will be deducted.")} /> : null}
              <ActionButton endpoint={`/api/money/claims/${r.claimId}/write-off`} label={t("Write it off")} variant="danger" askReason reasonLabel={t("Why write it off")} successText={t("Asked. A second sponsor approves it under Waiting for you.")} />
            </div>
          ) },
        ]} />
      )}

      <DataTable caption={t("All student returns, newest first")} rowKey={(r) => r.id} rows={returns} empty={t("No returns yet.")} columns={[
        { header: t("Return"), cell: (r) => r.ref },
        { header: t("Claim"), cell: (r) => <ClaimLink id={r.claimId} refText={r.claimRef} /> },
        { header: t("Amount"), cell: (r) => formatRupees(r.amountPaise) },
        { header: t("UTR"), cell: (r) => <span className="mono">{r.utr}</span> },
        { header: t("Status"), cell: (r) => <Badge tone={RET_TONE[r.status] ?? "neutral"}>{t(r.status)}</Badge> },
      ]} />
    </MoneyFrame>
  );
}
