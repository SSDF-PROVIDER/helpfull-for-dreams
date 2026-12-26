import type { ReactNode } from "react";
import { t } from "@/i18n";
import { Badge, Card, DataTable, fmtDate } from "@/components/ui";
import { STATUS_LABELS } from "@/lib/claim-status";
import type { ClaimRequest, ClaimRow } from "@/lib/claim-lists";
import { payableFrom } from "@/lib/instalments";
import type { Plan } from "@/lib/instalments";
import { formatRupees } from "@/lib/money";

export const rupeesOrDash = (p: number | null) => (p === null ? "-" : formatRupees(p));

/**
 * What the student asked for: purpose, bill and items. Shared by the review page and the read-only claim pages; `showEmergencyKind`
 * is off where the page already says it (the review page's Emergency alert).
 */
export function ClaimRequestCard({ request: r, showEmergencyKind = true, children }: { request: ClaimRequest; showEmergencyKind?: boolean; children?: ReactNode }) {
  return (
    <Card title={t("Claim")}>
      <p>{r.purpose || "-"}</p>
      {r.vendor || r.billNumber ? <p className="muted">{[r.vendor, r.billNumber, r.billDate].filter(Boolean).join(" - ")}</p> : null}
      {r.items.length > 0 ? <ul>{r.items.map((x, i) => <li key={i}>{x.description}: {formatRupees(x.amountPaise)}</li>)}</ul> : null}
      {showEmergencyKind && r.emergencyKind ? <p className="muted">{t("Emergency")}: {t(r.emergencyKind)}</p> : null}
      {r.totalCostPaise != null ? (
        <p>
          {t("Total cost {total}", { total: formatRupees(r.totalCostPaise) })}
          {r.otherFundingPaise ? ` - ${t("from elsewhere {amount}", { amount: formatRupees(r.otherFundingPaise) })}${r.otherFundingNote ? ` (${r.otherFundingNote})` : ""}` : ""}
          {" - "}<strong>{t("shortfall {gap}", { gap: formatRupees(r.totalCostPaise - (r.otherFundingPaise ?? 0)) })}</strong>
        </p>
      ) : null}
      {children}
    </Card>
  );
}

/**
 * A course paid on the institute's dates (requirements v1.1): each date, what the institute asks, the fund's part and
 * the student's. The fund's share is the amount approved (or asked for, before a decision), split the same way over every date.
 */
export function PlanTable({ plan, decided }: { plan: Plan; decided: boolean }) {
  return (
    <DataTable caption={t("Institute dates: the fund pays {pct}% of each ({fund} of {total})", { pct: plan.sharePct, fund: formatRupees(plan.fundPaise), total: formatRupees(plan.totalPaise) })}
      rowKey={(x) => String(x.no)} rows={plan.parts} columns={[
        { header: t("Part"), cell: (x) => `${x.no}` },
        { header: t("Institute date"), cell: (x) => <>{x.dueOn}{x.dueOn !== x.sentDueOn ? <span className="muted"> ({t("was {date}", { date: x.sentDueOn })})</span> : null}</> },
        { header: t("The institute asks"), cell: (x) => formatRupees(x.institutePaise) },
        { header: decided ? t("The fund pays") : t("The fund would pay"), cell: (x) => formatRupees(x.fundPaise) },
        { header: t("The student pays"), cell: (x) => formatRupees(x.institutePaise - x.fundPaise) },
        { header: t("Paid"), cell: (x) => (x.paid ? <Badge tone="ok">{t("Paid")}</Badge> : x.no === plan.parts.length ? t("after the certificate or reflection") : t("from {date}", { date: payableFrom(x) })) },
      ]} />
  );
}

/** A list of claims, each opened at `href(row)`. */
export function ClaimTable({ caption, rows, href, empty }: { caption: string; rows: ClaimRow[]; href: (r: ClaimRow) => string; empty: string }) {
  return (
    <DataTable caption={caption} rowKey={(r) => r.id} rows={rows} empty={empty} columns={[
      { header: t("Claim"), cell: (r) => <a href={href(r)}>{r.ref}</a> },
      { header: t("Category"), cell: (r) => <>{r.categoryName} {r.emergency ? <Badge tone="danger">{t("Emergency")}</Badge> : null} {r.health ? <Badge tone="info">{t("Health")}</Badge> : null}</> },
      { header: t("Amount"), cell: (r) => rupeesOrDash(r.amountPaise) },
      { header: t("Status"), cell: (r) => t(STATUS_LABELS[r.status]) },
      { header: t("Submitted"), cell: (r) => fmtDate(r.submittedAt) },
    ]} />
  );
}
