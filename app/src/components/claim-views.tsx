import type { ReactNode } from "react";
import { t } from "@/i18n";
import { Badge, Card, DataTable, fmtDate } from "@/components/ui";
import { STATUS_LABELS } from "@/lib/claim-status";
import type { ClaimRequest, ClaimRow } from "@/lib/claim-lists";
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
      {children}
    </Card>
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
