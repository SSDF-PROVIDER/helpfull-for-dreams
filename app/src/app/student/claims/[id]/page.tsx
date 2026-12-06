import { notFound } from "next/navigation";
import { z } from "zod";
import { t } from "@/i18n";
import { Alert, Badge, Card, DataTable, LinkButton, PageHeader, fmtDate } from "@/components/ui";
import { AppShell } from "@/components/shell";
import { ActionButton } from "@/components/client/action-button";
import { EmergencyProofForm } from "@/components/client/emergency-proof";
import { ClaimWizard } from "@/components/client/claim-wizard";
import { BUILT_ACTIONS, actionsFor } from "@/lib/claim-actions";
import { ClaimError, claimTimeline } from "@/lib/claims";
import type { TimelineItem } from "@/lib/claims";
import { getDraftView } from "@/lib/claim-form";
import { appealState } from "@/lib/appeals";
import { claimThread } from "@/lib/messages";
import { ApiForm } from "@/components/client/api-form";
import { emergencyInfo, NO_PROOF_STATUSES } from "@/lib/emergency";
import { EMERGENCY_KIND_WORDS } from "@/lib/domain";
import { loadWizardContext, toWizardDraft } from "@/lib/claim-form-view";
import { STATUS_LABELS } from "@/lib/claim-status";
import { CURRENT_DECLARATION, declarationText } from "@/lib/declaration";
import { getPool } from "@/lib/db";
import type { DocumentKind } from "@/lib/domain";
import { documentsFor } from "@/lib/documents";
import { formatRupees } from "@/lib/money";
import { paymentsDelayedFor } from "@/lib/payment-safety";
import { requireStudent } from "@/lib/page-auth";
import { lastDayBefore } from "@/lib/time";


export const dynamic = "force-dynamic";
export const metadata = { title: "My claim" };

const DOCUMENT_WORDS: Record<DocumentKind, string> = { bill: "Bill", claim_proof: "Proof", completion_proof: "Completion certificate", bank_proof: "Bank document", payment_proof: "Payment screenshot" };

export default async function MyClaim({ params }: { params: Promise<{ id: string }> }) {
  const p = await requireStudent();
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) notFound();
  const db = getPool();
  const view = await getDraftView(db, id, p.personId).catch((e) => { if (e instanceof ClaimError) return null; throw e; });
  if (!view) notFound(); // someone else's claim looks exactly like one that is not there
  const { claim, details, category, course } = view;
  const nav = [{ href: "/student", label: t("Home") }, { href: "/student/claims", label: t("My claims") }, { href: "/student/tickets", label: t("Help") }];

  if (claim.status === "draft") {
    const ctx = await loadWizardContext(db, p.personId);
    return (
      <AppShell home="/student" nav={nav} roleLabel={t("Student")}>
        <PageHeader title={`${t("Claim")} ${claim.ref}`} subtitle={category.name} />
        <ClaimWizard categories={ctx.wizardCategories.filter((c) => c.id === category.categoryId)} terms={ctx.terms} declaration={{ version: CURRENT_DECLARATION, paragraphs: declarationText(CURRENT_DECLARATION)! }} draft={await toWizardDraft(db, view)} />
      </AppShell>
    );
  }

  const emergency = await emergencyInfo(db, claim.id);
  const [timeline, documents] = [await claimTimeline(db, claim.id, { kind: "student", personId: p.personId }), await documentsFor(db, "claim", claim.id)];
  const appeal = await appealState(db, claim, new Date());
  const thread = await claimThread(db, claim.id, { kind: "student", personId: p.personId });
  // A rejection can be appealed once, within the appeal time (#51).
  const actions = actionsFor({ status: claim.status, claimType: claim.claimType, supportPeriod: category.supportPeriod }).filter((a) => BUILT_ACTIONS.has(a) && (a !== "appeal" || appeal.canAppeal));
  const declaration = details.declarationVersion ? declarationText(details.declarationVersion) : null;
  const bad = claim.status === "rejected" || claim.status === "cancelled" || claim.status === "expired";
  return (
    <AppShell home="/student" nav={nav} roleLabel={t("Student")}>
      <PageHeader title={`${t("Claim")} ${claim.ref}`} subtitle={category.name} />
      <div className="stack">
        {await paymentsDelayedFor(db, claim.status) ? <Alert kind="warning" title={t("Payments are delayed")}><p>{t("The trust has paused payments for a check. Your claim keeps its place and will be paid once they resume.")}</p></Alert> : null}
        <Card title={t("Status")}>
          <p><Badge tone={bad ? "danger" : "info"}>{t(STATUS_LABELS[claim.status])}</Badge></p>
          <p>{formatRupees(claim.amountRequestedPaise ?? 0)}{claim.amountApprovedPaise !== null ? ` · ${t("approved {amount}", { amount: formatRupees(claim.amountApprovedPaise) })}` : ""} · {details.purpose}</p>
          {claim.submittedAt ? <p className="muted">{t("Submitted on {when}", { when: fmtDate(claim.submittedAt) })}</p> : null}
          {course ? <p>{t("Paid in two parts: {pct}% after approval, the rest after your completion certificate, which is due by {date}.", { pct: course.firstPartPct, date: lastDayBefore(course.proofDueAt) })}</p> : null}
          {details.billNumber ? <p className="muted">{t("Bill")} {details.billNumber} · {details.vendor} · {details.billDate}</p> : null}
        </Card>
        {emergency && !NO_PROOF_STATUSES.includes(claim.status) ? (
          <Card title={t("Emergency proof")}>
            {emergency.kind ? <p>{t("Kind of emergency")}: <strong>{t(EMERGENCY_KIND_WORDS[emergency.kind])}</strong></p> : null}
            {emergency.hasProof ? (
              <Alert kind="success" title={t("We have your proof.")}><p>{t("An approver will look at it with your claim.")}</p></Alert>
            ) : emergency.windowOpen ? (
              <Alert kind="warning" title={t("Please send your proof by {date}.", { date: lastDayBefore(emergency.proofDueAt) })}><p>{t("A bill, a medical or police report, or a letter. Your claim is already with the fund; the proof helps it to be decided.")}</p></Alert>
            ) : (
              <Alert kind="error" title={t("The time to send proof has passed.")}><p>{t("Please contact the fund if you still have it.")}</p></Alert>
            )}
            {emergency.windowOpen ? <EmergencyProofForm claimId={claim.id} more={emergency.hasProof} /> : null}
          </Card>
        ) : null}
        {actions.length > 0 ? (
          <Card title={t("What you can do")}>
            {actions.includes("appeal") && appeal.canAppeal ? (
              <div className="stack">
                <p>{t("You may appeal this rejection once, until {date}. Someone who did not decide it before reviews it, and their decision is final.", { date: lastDayBefore(appeal.until) })}</p>
                <ActionButton endpoint={`/api/student/claims/${claim.id}/appeal`} label={t("Appeal this decision")} askReason reasonLabel={t("Why should it be approved? Add anything the approver did not have.")} successText={t("Your appeal was sent.")} />
              </div>
            ) : null}
            {actions.includes("cancel") ? (
              <ActionButton endpoint={`/api/student/claims/${claim.id}/cancel`} label={t("Cancel this claim")} variant="danger" askReason reasonLabel={t("Why are you cancelling? (optional)")} confirm={t("Cancel this claim? This cannot be undone.")} successText={t("The claim was cancelled.")} />
            ) : null}
          </Card>
        ) : null}
        <Card title={t("Messages")}>
            {thread.length === 0 ? <p className="muted">{t("No messages yet. The person reviewing your claim may write to you here.")}</p> : (
              <ul className="stack" style={{ listStyle: "none", padding: 0 }}>
                {thread.map((m) => <li key={m.id}><strong>{m.mine ? t("You") : m.from === "approver" ? t("Approver") : t("Sponsor")}</strong> <span className="muted">{fmtDate(m.at)}</span><p style={{ whiteSpace: "pre-wrap", margin: ".25rem 0 0" }}>{m.body}</p></li>)}
              </ul>
            )}
            <ApiForm endpoint={`/api/student/claims/${claim.id}/messages`} submitLabel={t("Send")} success={t("Sent.")} fields={[{ name: "body", label: t("Write a message"), type: "textarea", required: true, maxLength: 2000 }]} />
          </Card>
        {actions.includes("help") ? (
          <Card title={t("Need help with this claim?")}>
            <p className="muted">{t("This opens a help ticket linked to this claim. A sponsor answers within 30 days, usually much sooner.")}</p>
            <ApiForm endpoint="/api/student/tickets" submitLabel={t("Ask for help")} then="redirect" redirectTo="/student/tickets" success={t("Your ticket was opened.")} fields={[
              { name: "claimId", label: "", type: "hidden", value: claim.id },
              { name: "subject", label: t("Subject"), required: true, maxLength: 200, defaultValue: t("Help with claim {ref}", { ref: claim.ref }) },
              { name: "body", label: t("What do you need?"), type: "textarea", required: true, maxLength: 2000 },
            ]} />
          </Card>
        ) : null}
        <DataTable<TimelineItem> caption={t("What happened")} rows={timeline} rowKey={(i) => `${i.at.toISOString()}-${i.to}`} columns={[
          { header: t("When"), cell: (i) => fmtDate(i.at) },
          { header: t("What"), cell: (i) => t(i.label) },
          { header: t("By"), cell: (i) => t(i.by) },
          { header: t("Note"), cell: (i) => i.reason ?? "" },
        ]} />
        {documents.length > 0 ? (
          <Card title={t("Documents")}>
            <ul className="stack" style={{ listStyle: "none", padding: 0 }}>
              {documents.map((d) => <li key={d.documentId}>{t(DOCUMENT_WORDS[d.kind])} · {t("version {v}", { v: d.version })} · {fmtDate(d.uploadedAt)} {d.scanStatus === "pending" ? <Badge tone="info">{t("Being checked")}</Badge> : null}</li>)}
            </ul>
          </Card>
        ) : null}
        {declaration && details.declarationAt ? (
          <Card title={t("Your declaration")}>
            <p className="muted">{t("You accepted this on {when} (version {v}).", { when: fmtDate(details.declarationAt), v: details.declarationVersion ?? "" })}</p>
            <details><summary>{t("Read it again")}</summary>{declaration.map((para) => <p key={para}>{para}</p>)}</details>
          </Card>
        ) : null}
        <Alert kind="info" title={t("Payment details will appear here once the claim is paid.")} />
        <p><LinkButton href="/student/claims" variant="secondary">{t("All my claims")}</LinkButton></p>
      </div>
    </AppShell>
  );
}
