import { t } from "@/i18n";
import { Badge, Card, EmptyState, fmtDate } from "@/components/ui";
import { ActionButton } from "@/components/client/action-button";
import { ApiForm } from "@/components/client/api-form";
import { ProofImage } from "@/components/client/admin-tools";
import { MoneyFrame } from "@/components/money";
import { bankChecks } from "@/lib/bank";
import { getPool } from "@/lib/db";
import { requireStaff } from "@/lib/page-auth";

export const dynamic = "force-dynamic";
export const metadata = { title: "Bank details to check" };

/**
 * Students' new bank details: add the account as a beneficiary in net banking, compare the name the bank shows with
 * the passbook or cheque photo, then say whether it matches. A mismatch goes to manual review (verify with a note, or reject).
 */
export default async function BankChecks() {
  const p = await requireStaff({ roles: ["sponsor"] });
  const checks = await bankChecks(getPool());
  return (
    <MoneyFrame p={p} current="/staff/sponsor/money/bank-checks" title={t("Bank details to check")} subtitle={t("Add each account as a beneficiary in net banking and compare the name the bank shows with the photo. Every view of the photo is recorded.")}>
      {checks.length === 0 ? <EmptyState title={t("No bank details are waiting.")} /> : (
        <div className="cols-2">
          {checks.map((c) => (
            <Card key={c.versionId} as="article">
              <h2 style={{ marginTop: 0 }}>{c.holderName} {c.status === "review" ? <Badge tone="warn">{t("Manual review")}</Badge> : null} {c.isChange ? <Badge tone="info">{t("A change")}</Badge> : null}</h2>
              <dl className="stack">
                <div><dt className="muted">{t("Account number")}</dt><dd className="mono">{c.accountNumber}</dd></div>
                <div><dt className="muted">{t("IFSC")}</dt><dd className="mono">{c.ifsc}</dd></div>
                {c.upiId ? <div><dt className="muted">{t("UPI ID")}</dt><dd className="mono">{c.upiId}</dd></div> : null}
                {c.previousHolderName ? <div><dt className="muted">{t("Name on the old account")}</dt><dd>{c.previousHolderName}</dd></div> : null}
                <div><dt className="muted">{t("Sent")}</dt><dd>{fmtDate(c.createdAt)}</dd></div>
                {c.checkNote ? <div><dt className="muted">{t("Note so far")}</dt><dd>{c.checkNote}</dd></div> : null}
              </dl>
              <ProofImage url={`/api/money/bank-checks/${c.versionId}/photo`} />
              {c.status === "pending_check" ? (
                <div className="row" style={{ marginTop: "1rem" }}>
                  <ActionButton endpoint={`/api/money/bank-checks/${c.versionId}`} body={{ nameMatches: true }} label={t("The name matches")} successText={t("Verified.")} />
                  <ActionButton endpoint={`/api/money/bank-checks/${c.versionId}`} body={{ nameMatches: false }} label={t("The name does not match")} variant="secondary" askReason reasonField="note" reasonLabel={t("What the bank shows")} successText={t("Moved to manual review.")} />
                </div>
              ) : (
                <div className="stack" style={{ marginTop: "1rem" }}>
                  <ApiForm endpoint={`/api/money/bank-checks/${c.versionId}`} submitLabel={t("Accept after review")} success={t("Verified.")} fields={[
                    { name: "nameMatches", label: "", type: "hidden", value: "true", bool: true },
                    { name: "note", label: t("Why it can be accepted"), type: "textarea", required: true, maxLength: 500 },
                  ]} />
                  <ActionButton endpoint={`/api/money/bank-checks/${c.versionId}/reject`} label={t("Reject: the student enters them again")} variant="danger" askReason successText={t("Rejected. The student is told why.")} />
                </div>
              )}
            </Card>
          ))}
        </div>
      )}
    </MoneyFrame>
  );
}
