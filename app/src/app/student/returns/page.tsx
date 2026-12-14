import { t } from "@/i18n";
import { Badge, Card, DataTable, PageHeader, fmtDate } from "@/components/ui";
import { AppShell, studentNav } from "@/components/shell";
import { ActionButton } from "@/components/client/action-button";
import { ApiForm } from "@/components/client/api-form";
import { formatRupees } from "@/lib/money";
import { getPool } from "@/lib/db";
import { CURRENT_DECLARATION } from "@/lib/declaration";
import { requireStudent } from "@/lib/page-auth";
import { recurringOf } from "@/lib/recurring";
import { listStudentReturns } from "@/lib/student-returns";
import { todayIst } from "@/components/money";

export const dynamic = "force-dynamic";
export const metadata = { title: "Money I return" };

const TONE: Record<string, "warn" | "ok" | "neutral"> = { unconfirmed: "warn", confirmed: "ok", cancelled: "neutral" };

/** Money the student paid back (to record one, open the claim it belongs to), and their monthly repeats. */
export default async function MyReturns() {
  const p = await requireStudent();
  const db = getPool();
  const [returns, repeats] = await Promise.all([listStudentReturns(db, p.personId, { studentPersonId: p.personId }), recurringOf(db, p.personId)]);
  const active = repeats.filter((r) => r.status === "active");
  return (
    <AppShell home="/student" nav={studentNav()} roleLabel={t("Student")}>
      <PageHeader title={t("Money I return and repeats")} subtitle={t("To pay money back, open the claim it belongs to and choose \"I paid money back to the fund\".")} />
      <div className="stack">
        <DataTable caption={t("Money I paid back")} rowKey={(r) => r.id} rows={returns} empty={t("You have not paid anything back.")} columns={[
          { header: t("Return"), cell: (r) => r.ref },
          { header: t("Claim"), cell: (r) => <a href={`/student/claims/${r.claimId}`}>{r.claimRef}</a> },
          { header: t("Amount"), cell: (r) => formatRupees(r.amountPaise) },
          { header: t("UTR"), cell: (r) => <span className="mono">{r.utr}</span> },
          { header: t("Status"), cell: (r) => <Badge tone={TONE[r.status] ?? "neutral"}>{r.status === "unconfirmed" ? t("Waiting for the fund to see it") : t(r.status)}</Badge> },
          { header: t("Actions"), cell: (r) => r.status === "unconfirmed" ? <ActionButton endpoint={`/api/student/returns/${r.id}/cancel`} label={t("Cancel (entered by mistake)")} variant="ghost" askReason successText={t("Cancelled.")} /> : null },
        ]} />

        <h2>{t("Monthly repeats")}</h2>
        {active.length === 0 ? <p className="muted">{t("No monthly repeat is on. You can turn one on from a paid monthly claim.")}</p> : active.map((r) => (
          <Card key={r.id} as="article" title={t("{amount} a month, until {until}", { amount: formatRupees(r.amountPaise), until: fmtDate(r.until) })}>
            <p className="muted">{t("Last confirmed: {month}", { month: r.lastConfirmedMonth })} · <a href={`/student/claims/${r.lastClaimId}`}>{t("last claim")}</a></p>
            <details className="more">
              <summary>{t("Confirm this month")}</summary>
              <p className="muted">{t("The same amount as the first month is approved by itself; a different amount waits for an approver.")}</p>
              <ApiForm endpoint={`/api/student/recurring/${r.id}/confirm`} submitLabel={t("Confirm this month")} success={t("Confirmed.")} fields={[
                { name: "amountPaise", label: t("Amount on this month's receipt (₹)"), type: "number", rupees: true, required: true, defaultValue: String(r.amountPaise / 100) },
                { name: "billNumber", label: t("Receipt number"), required: true, maxLength: 100 },
                { name: "billDate", label: t("Receipt date"), type: "date", required: true, defaultValue: todayIst() },
                { name: "file", label: t("Photo or PDF of the receipt"), type: "file", required: true },
                { name: "declarationVersion", label: "", type: "hidden", value: CURRENT_DECLARATION },
                { name: "accepted", label: t("I confirm the declaration I accepted for the first month still holds: this is true and the money is used for this purpose."), type: "checkbox" },
              ]} />
            </details>
            <ActionButton endpoint={`/api/student/recurring/${r.id}/stop`} label={t("Stop the monthly repeat")} variant="secondary" confirm={t("Stop repeating this claim every month?")} successText={t("Stopped.")} />
          </Card>
        ))}
      </div>
    </AppShell>
  );
}
