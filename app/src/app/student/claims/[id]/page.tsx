import { notFound } from "next/navigation";
import { z } from "zod";
import { t } from "@/i18n";
import { Alert, Badge, Card, DataTable, LinkButton, PageHeader, fmtDate } from "@/components/ui";
import { AppShell, studentNav } from "@/components/shell";
import { ActionButton } from "@/components/client/action-button";
import { ApiForm } from "@/components/client/api-form";
import { EmergencyProofForm } from "@/components/client/emergency-proof";
import { MessageList } from "@/components/message-list";
import { ClaimWizard } from "@/components/client/claim-wizard";
import { actionsFor } from "@/lib/claim-actions";
import { ClaimError, claimTimeline } from "@/lib/claims";
import type { TimelineItem } from "@/lib/claims";
import { getDraftView } from "@/lib/claim-form";
import { appealState } from "@/lib/appeals";
import { notReceivedState } from "@/lib/not-received";
import { emergencyInfo, NO_PROOF_STATUSES } from "@/lib/emergency";
import { EMERGENCY_KIND_WORDS } from "@/lib/domain";
import { loadWizardContext, toWizardDraft } from "@/lib/claim-form-view";
import { STATUS_LABELS } from "@/lib/claim-status";
import { CURRENT_DECLARATION, declarationText } from "@/lib/declaration";
import { getPool } from "@/lib/db";
import { DOCUMENT_WORDS } from "@/lib/claim-documents";
import { heldUntil } from "@/lib/review-cycles";
import { documentsFor } from "@/lib/documents";
import { MESSAGE_LIMITS, threadFor, ticketsOfStudent } from "@/lib/messaging";
import { PlanTable } from "@/components/claim-views";
import { planOf } from "@/lib/instalments";
import { laterSupportForStudent } from "@/lib/later-support";
import { formatRupees } from "@/lib/money";
import { paymentsDelayedFor } from "@/lib/payment-safety";
import { requireStudent } from "@/lib/page-auth";
import { lastDayBefore } from "@/lib/time";
import { modeOptions, todayIst } from "@/components/money";
import { returnAsked } from "@/lib/bill-checks";
import { REFLECTION_KEYS, REFLECTION_LIMITS, REFLECTION_QUESTIONS, proofOptions } from "@/lib/course-proof";


export const dynamic = "force-dynamic";
export const metadata = { title: "My claim" };


export default async function MyClaim({ params }: { params: Promise<{ id: string }> }) {
  const p = await requireStudent();
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) notFound();
  const db = getPool();
  const view = await getDraftView(db, id, p.personId).catch((e) => { if (e instanceof ClaimError) return null; throw e; });
  if (!view) notFound(); // someone else's claim looks exactly like one that is not there
  const { claim, details, category, course } = view;
  const nav = studentNav();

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
  const [messages, helpOpen] = [await threadFor(db, { claimId: claim.id, viewer: { personId: p.personId, role: "student" } }), (await ticketsOfStudent(db, p.personId)).find((x) => x.claimId === claim.id && x.kind === "help" && x.status !== "closed")];
  const [timeline, documents] = [await claimTimeline(db, claim.id, { kind: "student", personId: p.personId }), await documentsFor(db, "claim", claim.id)];
  const appeal = await appealState(db, claim, new Date());
  const proof = await proofOptions(db, claim.id); // a course's second part: a certificate, a reflection, or both
  const notReceived = await notReceivedState(db, claim, new Date()); // #63
  // Requirements v1.1: a course on the institute's dates, and later support noted on this claim (never a promise until approved).
  const plan = await planOf(db, claim.id);
  const later = (await laterSupportForStudent(db, p.personId)).filter((l) => l.claimId === claim.id);
  // Part of it paid (a course): it can no longer be cancelled, so the button is not offered.
  const partPaid = (await db.query("SELECT 1 FROM payments WHERE claim_id = $1 AND status <> 'returned'", [claim.id])).rows.length > 0;
  // A rejection can be appealed once, within the appeal time (#51).
  const actions = actionsFor({ status: claim.status, claimType: claim.claimType, supportPeriod: category.supportPeriod, returnAsked: claim.status === "bill_verified" && await returnAsked(db, claim.id) }).filter((a) => a !== "appeal" || appeal.canAppeal);
  const declaration = details.declarationVersion ? declarationText(details.declarationVersion) : null;
  // The approver's question is the reason on the latest move to "More information needed".
  const question = actions.includes("edit_resubmit") ? [...timeline].reverse().find((i) => i.to === "info_requested")?.reason ?? null : null;
  // A category reviewed on a cycle: the day this claim reaches the approvers (requirements v1.1, section 7).
  const reviewOn = claim.status === "awaiting_approver" && claim.submittedAt ? heldUntil(category, claim.submittedAt, new Date()) : null;
  const bad = claim.status === "rejected" || claim.status === "cancelled" || claim.status === "expired";
  return (
    <AppShell home="/student" nav={nav} roleLabel={t("Student")}>
      <PageHeader title={`${t("Claim")} ${claim.ref}`} subtitle={category.name} />
      <div className="stack">
        {await paymentsDelayedFor(db, claim.status) ? <Alert kind="warning" title={t("Payments are delayed")}><p>{t("The fund has paused payments for a check. Your claim keeps its place and will be paid once they resume.")}</p></Alert> : null}
        <Card title={t("Status")}>
          <p><Badge tone={bad ? "danger" : "info"}>{t(STATUS_LABELS[claim.status])}</Badge></p>
          <p>{formatRupees(claim.amountRequestedPaise ?? 0)}{claim.amountApprovedPaise !== null ? ` · ${t("approved {amount}", { amount: formatRupees(claim.amountApprovedPaise) })}` : ""} · {details.purpose}</p>
          {claim.submittedAt ? <p className="muted">{t("Submitted on {when}", { when: fmtDate(claim.submittedAt) })}</p> : null}
          {reviewOn ? <p>{t("Claims in {category} are looked at together on a review day. Yours will be looked at on {date}.", { category: category.name, date: reviewOn })}</p> : null}
          {plan ? <p>{t("Paid on the institute's dates: the fund's share of each date is paid from {days} days before it, and the last part after your completion certificate or learning reflection.", { days: plan.leadDays })}</p> : null}
          {course && !plan ? <p>{t("Paid in two parts: {pct}% after approval, the rest after your completion certificate or your learning reflection, due by {date}.", { pct: course.firstPartPct, date: lastDayBefore(course.proofDueAt) })}</p> : null}
          {details.billNumber ? <p className="muted">{t("Bill")} {details.billNumber} · {details.vendor} · {details.billDate}</p> : null}
        </Card>
        {plan ? <Card title={t("The institute's dates")}><PlanTable plan={plan} decided={claim.amountApprovedPaise !== null} /></Card> : null}
        {later.filter((l) => l.status !== "withdrawn").map((l) => (
          <Card key={l.id} title={t("Possible later support")}>
            <p><strong>{t("Up to {amount}", { amount: formatRupees(l.amountPaise) })}</strong> {t("in {category}, if {condition}", { category: l.categoryName, condition: l.condition })}</p>
            {l.status === "proposed" ? <p className="muted">{t("This is not a promise, and no money is set aside for it. The fund decides later and will tell you.")}</p> : null}
            {l.status === "declined" ? <p>{t("Not given")}{l.decisionNote ? `: ${l.decisionNote}` : "."}</p> : null}
            {l.status === "approved" ? (l.usedBy
              ? <p>{t("Approved, and claimed with {ref}.", { ref: l.usedBy.ref })}</p>
              : <><p>{t("Approved. Send a claim for it when you are ready; it is decided like any other claim.")}</p><p><LinkButton href={`/student/claims/new?category=${l.categoryId}&later=${l.id}`}>{t("Claim it")}</LinkButton></p></>) : null}
          </Card>
        ))}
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
            {actions.includes("edit_resubmit") ? (
              <div className="stack">
                <Alert kind="warning" title={t("The approver asked a question")}>{question ? <p>{question}</p> : null}</Alert>
                <p>{t("If they asked for a document, add it first. Then send your answer: the claim goes back to the approver, and documents can no longer be added. A message below does not send it back.")}</p>
                <ApiForm endpoint={`/api/student/claims/${claim.id}/documents`} submitLabel={t("Add the document")} success={t("Added.")} then="refresh" fields={[
                  { name: "kind", label: "", type: "hidden", value: "claim_proof" },
                  { name: "file", label: t("Photo or PDF of the document"), type: "file", required: true },
                ]} />
                <ApiForm endpoint={`/api/student/claims/${claim.id}/answer`} submitLabel={t("Send my answer")} success={t("Sent back to the approver.")} then="refresh"
                  fields={[{ name: "body", label: t("Your answer"), type: "textarea", required: true, maxLength: MESSAGE_LIMITS.bodyMax }]} />
              </div>
            ) : null}
            {actions.includes("appeal") && appeal.canAppeal ? (
              <div className="stack">
                <p>{t("You may appeal this rejection once, until {date}. Someone who did not decide it before reviews it, and their decision is final.", { date: lastDayBefore(appeal.until) })}</p>
                <ActionButton endpoint={`/api/student/claims/${claim.id}/appeal`} label={t("Appeal this decision")} askReason reasonLabel={t("Why should it be approved? Add anything the approver did not have.")} successText={t("Your appeal was sent.")} />
              </div>
            ) : null}
            {actions.includes("accept_partial") ? (
              <div className="stack">
                <p>{t("{amount} of the {asked} you asked for was approved. Accept it to be paid that amount, or cancel the claim. If you do not reply in time, it is cancelled.", { amount: formatRupees(claim.amountApprovedPaise ?? 0), asked: formatRupees(claim.amountRequestedPaise ?? 0) })}</p>
                <ActionButton endpoint={`/api/student/claims/${claim.id}/accept`} label={t("Accept {amount}", { amount: formatRupees(claim.amountApprovedPaise ?? 0) })} successText={t("Accepted. It will be paid soon.")} />
              </div>
            ) : null}
            {actions.includes("cancel") && !partPaid ? (
              <ActionButton endpoint={`/api/student/claims/${claim.id}/cancel`} label={t("Cancel this claim")} variant="danger" askReason reasonLabel={t("Why are you cancelling? (optional)")} confirm={t("Cancel this claim? This cannot be undone.")} successText={t("The claim was cancelled.")} />
            ) : null}
            {actions.includes("not_received") && notReceived && (notReceived.openTicketId || !notReceived.closed) ? (
              notReceived.openTicketId ? (
                <p><LinkButton href={`/student/tickets/${notReceived.openTicketId}`} variant="secondary">{t("See your 'not received' report")}</LinkButton></p>
              ) : notReceived.available ? (
                <details>
                  <summary>{t("Payment not received?")}</summary>
                  <p className="muted">{t("Payment {ref} of {amount}, UTR {utr}, paid on {date}{account}. Check your bank account first; if it is not there, tell the fund and a sponsor will check it with the bank.", { ref: notReceived.payment.ref, amount: formatRupees(notReceived.payment.amountPaise), utr: notReceived.payment.utr, date: notReceived.payment.paidOn, account: notReceived.payment.accountLast4 ? ` ${t("to the account ending {last4}", { last4: notReceived.payment.accountLast4 })}` : "" })}</p>
                  <ApiForm endpoint={`/api/student/claims/${claim.id}/not-received`} submitLabel={t("Report: not received")} success={t("Reported. A sponsor will check it with the bank.")} then="refresh"
                    fields={[{ name: "note", label: t("Anything to add (optional)"), type: "textarea", maxLength: 1500 }]} />
                  {notReceived.closesAt ? <p className="muted">{t("You can report this here until {date}. After that, use \"Ask for help\".", { date: fmtDate(notReceived.closesAt) })}</p> : null}
                </details>
              ) : (
                <p className="muted">{t("Bank transfers can take a few days. If the money has not reached you by {date}, you can report it here.", { date: fmtDate(notReceived.availableFrom) })}</p>
              )
            ) : null}
            {actions.includes("upload_bill") ? (
              <div className="stack">
                <p>{t("Send the bill for what you bought with this money. Until it is checked, it counts as an open bill.")}</p>
                <ApiForm endpoint={`/api/student/claims/${claim.id}/bill`} submitLabel={t("Send the bill")} success={t("Bill sent. It is checked next.")} fields={[
                  { name: "file", label: t("Photo or PDF of the bill"), type: "file", required: true },
                ]} />
              </div>
            ) : null}
            {proof.certificate || proof.reflection ? (
              <div className="stack">
                {claim.status === "proof_submitted"
                  ? <p>{t("A sponsor checks what you sent next. You can add the other one too if you like.")}</p>
                  : <p>{t("For the rest of the course fee, send your completion certificate, write about what you learned, or both. Marks and certificates are not the only thing that counts: an honest try that did not work out is fine.")}</p>}
                {proof.certificate ? (
                  <ApiForm endpoint={`/api/student/claims/${claim.id}/proof`} submitLabel={t("Send the completion proof")} success={t("Proof sent. A sponsor checks it next.")} fields={[
                    { name: "file", label: t("Photo or PDF of the certificate, result or letter"), type: "file", required: true },
                  ]} />
                ) : null}
                {proof.reflection ? (
                  <details>
                    <summary>{t("Write about what you learned")}</summary>
                    <ApiForm endpoint={`/api/student/claims/${claim.id}/reflection`} submitLabel={t("Send my reflection")} success={t("Reflection sent. A sponsor reads it next.")} fields={
                      REFLECTION_KEYS.map((k) => ({ name: k, label: t(REFLECTION_QUESTIONS[k]), type: "textarea" as const, required: true, maxLength: REFLECTION_LIMITS.max }))
                    } />
                  </details>
                ) : null}
              </div>
            ) : null}
            {actions.includes("repeat_monthly") ? (
              <div className="stack">
                <p>{t("Need the same support every month? Turn on monthly repeat: each month you confirm it with that month's receipt.")}</p>
                <ActionButton endpoint={`/api/student/claims/${claim.id}/repeat`} label={t("Repeat monthly")} variant="secondary" successText={t("Monthly repeat is on. See it on Money I return and repeats.")} />
              </div>
            ) : null}
            {actions.includes("return_money") ? (
              <details>
                <summary>{t("I paid money back to the fund")}</summary>
                <p className="muted">{t("Pay into the fund's bank account, then enter the transfer here. A sponsor, or the bank statement, confirms it.")}</p>
                <ApiForm endpoint="/api/student/returns" submitLabel={t("Record my return")} success={t("Recorded. It is confirmed once the fund sees it in the bank.")} fields={[
                  { name: "claimId", label: "", type: "hidden", value: claim.id },
                  { name: "amountPaise", label: t("Amount paid back (₹)"), type: "number", rupees: true, required: true },
                  { name: "mode", label: t("How you paid"), type: "select", required: true, options: modeOptions() },
                  { name: "utr", label: t("UTR / transaction reference"), required: true, maxLength: 40 },
                  { name: "paidOn", label: t("Paid on"), type: "date", required: true, defaultValue: todayIst() },
                  { name: "reason", label: t("Why (for example: did not use all of it)"), required: true, maxLength: 500 },
                ]} />
              </details>
            ) : null}
            {actions.includes("help") ? (
              helpOpen ? (
                <p><LinkButton href={`/student/tickets/${helpOpen.id}`} variant="secondary">{t("See your help request")}</LinkButton></p>
              ) : (
                <details>
                  <summary>{t("Ask for help")}</summary>
                  <ApiForm endpoint={`/api/student/claims/${claim.id}/help`} submitLabel={t("Send request")} success={t("Your request was sent to the fund.")}
                    fields={[{ name: "body", label: t("What do you need help with?"), type: "textarea", required: true, maxLength: MESSAGE_LIMITS.bodyMax }]} />
                </details>
              )
            ) : null}
          </Card>
        ) : null}
        <Card title={t("Messages")}>
          <p className="muted">{t("Write here if the approver looking at your claim needs to ask you something, or you want to tell them something. They cannot see your phone number or email.")}</p>
          <MessageList messages={messages} empty={t("No messages yet.")} />
          <ApiForm endpoint={`/api/student/claims/${claim.id}/messages`} submitLabel={t("Send message")} success={t("Sent.")}
            fields={[{ name: "body", label: t("Your message"), type: "textarea", required: true, maxLength: MESSAGE_LIMITS.bodyMax }]} />
        </Card>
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
