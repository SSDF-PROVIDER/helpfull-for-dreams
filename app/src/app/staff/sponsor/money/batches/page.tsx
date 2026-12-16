import { t } from "@/i18n";
import { Badge, Card, EmptyState, LinkButton, fmtDate } from "@/components/ui";
import { ActionButton } from "@/components/client/action-button";
import { DownloadButton } from "@/components/client/download-button";
import { ClaimLink, MoneyFrame } from "@/components/money";
import { getPool } from "@/lib/db";
import { formatRupees } from "@/lib/money";
import { requireStaff } from "@/lib/page-auth";
import { listBatches } from "@/lib/payment-batches";

export const dynamic = "force-dynamic";
export const metadata = { title: "Bank batches" };

const TONE = { exported: "warn", paid: "ok", cancelled: "neutral" } as const;

/** Bank batch files already made: download again, and cancel a line the bank did not pay (the claim goes back on Ready to pay). */
export default async function Batches() {
  const p = await requireStaff({ roles: ["sponsor"] });
  const batches = await listBatches(getPool());
  return (
    <MoneyFrame p={p} current="/staff/sponsor/money/batches" title={t("Bank batches")} subtitle={t("Files made for the bank's bulk upload. New batches are made from Ready to pay.")}>
      <p><LinkButton href="/staff/sponsor/money/pay" variant="secondary">{t("Make a new batch")}</LinkButton></p>
      {batches.length === 0 ? <EmptyState title={t("No batches yet.")} /> : batches.map((b) => {
        const total = b.items.filter((i) => i.status !== "cancelled").reduce((s, i) => s + i.amountPaise, 0);
        return (
          <Card key={b.id} as="article" title={`${b.ref} · ${formatRupees(total)}`}>
            <p className="muted">{t("{mode} from {account}, made {when}", { mode: b.mode.toUpperCase(), account: b.fromAccount, when: fmtDate(b.createdAt) })}</p>
            <DownloadButton href={`/api/money/batches/${b.id}/file`} label={t("Download the file again")} />
            <ul className="stack" style={{ listStyle: "none", padding: 0, marginTop: "1rem" }}>
              {b.items.map((i) => (
                <li key={i.id} className="row">
                  <span><ClaimLink id={i.claimId} refText={i.claimRef} /> · {formatRupees(i.amountPaise)} · ••••{i.last4} <Badge tone={TONE[i.status]}>{t(i.status)}</Badge></span>
                  {i.status === "exported" ? <ActionButton endpoint={`/api/money/batches/items/${i.id}/cancel`} label={t("The bank did not pay this")} variant="secondary" askReason reasonLabel={t("What happened")} successText={t("Cancelled. The claim is back on Ready to pay.")} /> : null}
                </li>
              ))}
            </ul>
          </Card>
        );
      })}
    </MoneyFrame>
  );
}
