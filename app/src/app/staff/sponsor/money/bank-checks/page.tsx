import { t } from "@/i18n";
import { Alert, Badge, Card, EmptyState, fmtDate } from "@/components/ui";
import { ActionButton } from "@/components/client/action-button";
import { ApiForm } from "@/components/client/api-form";
import { ProofImage } from "@/components/client/admin-tools";
import { cardWarningText } from "@/components/client/messages";
import { MoneyFrame } from "@/components/money";
import { bankChecks } from "@/lib/bank";
import { getPool } from "@/lib/db";
import { requireStaff } from "@/lib/page-auth";

export const dynamic = "force-dynamic";
export const metadata = { title: "Bank details to check" };

/**
 * Students' new bank details: add the account as a beneficiary in net banking, compare the name the bank shows with
 * the student, their ID card and the passbook or cheque photo, then say whether it matches. A mismatch goes to manual review (verify with a note, or reject).
 */
export default async function BankChecks() {
  const p = await requireStaff({ roles: ["sponsor"] });
  const checks = await bankChecks(getPool());
  return (
    <MoneyFrame p={p} current="/staff/sponsor/money/bank-checks" title={t("Bank details to check")} subtitle={t("Add each account as a beneficiary in net banking and compare the name the bank shows with the student, their ID card and the passbook. Every view of a photo is recorded.")}>
      {checks.length === 0 ? <EmptyState title={t("No bank details are waiting.")} /> : (
        <div className="cols-2">
          {checks.map((c) => {
            const warnings = [...(c.nameDiffers ? [t("The account holder's name is not the student's name.")] : []), ...(c.card?.warnings ?? []).map(cardWarningText)];
            return (
            <Card key={c.versionId} as="article">
              <h2 style={{ marginTop: 0 }}>{c.student.name ?? c.holderName} {c.status === "review" ? <Badge tone="warn">{t("Manual review")}</Badge> : null} {c.isChange ? <Badge tone="info">{t("A change")}</Badge> : null}</h2>
              {warnings.length > 0 ? <Alert kind="warning" title={t("Look closely before you accept")}><ul>{warnings.map((w) => <li key={w}>{w}</li>)}</ul></Alert> : null}
              <dl className="stack">
                <div><dt className="muted">{t("Student")}</dt><dd>{c.student.name ?? "-"}, <span className="mono">{c.student.studentId ?? "-"}</span>, {t("passing {year}", { year: c.student.passingYear })}</dd></div>
                <div><dt className="muted">{t("Account holder")}</dt><dd>{c.holderName}</dd></div>
                <div><dt className="muted">{t("Account number")}</dt><dd className="mono">{c.accountNumber}</dd></div>
                <div><dt className="muted">{t("IFSC")}</dt><dd className="mono">{c.ifsc}</dd></div>
                {c.upiId ? <div><dt className="muted">{t("UPI ID")}</dt><dd className="mono">{c.upiId}</dd></div> : null}
                {c.previousHolderName ? <div><dt className="muted">{t("Name on the old account")}</dt><dd>{c.previousHolderName}</dd></div> : null}
                <div><dt className="muted">{t("Sent")}</dt><dd>{fmtDate(c.createdAt)}</dd></div>
                {c.checkNote ? <div><dt className="muted">{t("Note so far")}</dt><dd>{c.checkNote}</dd></div> : null}
              </dl>
              <h3>{t("ID card")}</h3>
              {c.card?.status === "clean" ? <ProofImage url={`/api/money/bank-checks/${c.versionId}/id-card`} own={{ show: t("Show the ID card"), alt: t("The student's ID card") }} />
                : <p className="muted">{c.card?.status === "pending" ? t("The ID card is being checked for viruses. Please look again in a few minutes.") : t("No ID card on file.")}</p>}
              <h3>{t("Passbook or cheque")}</h3>
              <ProofImage url={`/api/money/bank-checks/${c.versionId}/photo`} own={{ show: t("Show the passbook or cheque"), alt: t("The passbook or cheque") }} />
              {c.status === "pending_check" && warnings.length > 0 ? (
                <div className="stack" style={{ marginTop: "1rem" }}>
                  <ApiForm endpoint={`/api/money/bank-checks/${c.versionId}`} submitLabel={t("Accept, with this reason")} success={t("Verified.")} fields={[
                    { name: "nameMatches", label: "", type: "hidden", value: "true", bool: true },
                    { name: "note", label: t("Why it can be accepted"), type: "textarea", required: true, maxLength: 500, hint: t("For example: it is the student's father's account, confirmed by phone.") },
                  ]} />
                  <ActionButton endpoint={`/api/money/bank-checks/${c.versionId}`} body={{ nameMatches: false }} label={t("Something is wrong")} variant="secondary" askReason reasonField="note" reasonLabel={t("What is wrong")} successText={t("Moved to manual review.")} />
                </div>
              ) : c.status === "pending_check" ? (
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
            );
          })}
        </div>
      )}
    </MoneyFrame>
  );
}
