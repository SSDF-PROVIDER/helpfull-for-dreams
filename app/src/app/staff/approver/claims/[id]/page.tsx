import { notFound } from "next/navigation";
import { t } from "@/i18n";
import { Alert, Badge, Card, DataTable, fmtDate } from "@/components/ui";
import { AppShell, roleLabel, staffNav } from "@/components/shell";
import { ApiForm } from "@/components/client/api-form";
import { PlanTable } from "@/components/claim-views";
import { MessageList } from "@/components/message-list";
import { netPaid } from "@/lib/bill-checks";
import { claimNotes, isClaimId } from "@/lib/claims";
import { REFLECTION_KEYS, REFLECTION_QUESTIONS, listReflections } from "@/lib/course-proof";
import { getPool } from "@/lib/db";
import { DomainError } from "@/lib/domain-error";
import { MESSAGE_LIMITS, MessageError, threadFor } from "@/lib/messaging";
import { planOf } from "@/lib/instalments";
import { formatRupees } from "@/lib/money";
import { requireStaff } from "@/lib/page-auth";
import { postCheckPanel } from "@/lib/post-checks";
import { DECIDABLE, REJECT_REASONS, reviewClaim } from "@/lib/review";
import { ADVICE, REVIEW_TEXT } from "@/lib/reviewers";
import type { Advice } from "@/lib/reviewers";
import { ClaimReviewSummary, exceptionFields } from "@/components/claim-review";

export const dynamic = "force-dynamic";
export const metadata = { title: "Review a claim" };

export default async function ReviewClaim({ params }: { params: Promise<{ id: string }> }) {
  const p = await requireStaff({ roles: ["approver", "sponsor", "reviewer"] });
  const { id } = await params;
  if (!isClaimId(id)) notFound();
  const v = await reviewClaim(getPool(), { claimId: id, personId: p.personId, roles: p.roles }).catch((e: unknown) => {
    if (e instanceof DomainError) notFound();
    throw e;
  });
  // A reviewer (requirements v1.1, section 2) reads the claim and gives advice: no decision, message, bill or payment.
  if (v.as === "reviewer") {
    return (
      <AppShell home="/staff" nav={staffNav(p.roles)} roleLabel={roleLabel(p.roles)}>
        <ClaimReviewSummary v={v} />
        {v.ask ? (
          <Card title={t("Your advice")}>
            <ApiForm endpoint={`/api/reviewer/asks/${v.ask.id}`} submitLabel={t("Send my advice")} success={t("Sent. The sponsor has been told.")} then="redirect" redirectTo="/staff/reviewer" fields={[
              { name: "advice", label: t("I advise"), type: "select", required: true, options: (Object.keys(ADVICE) as Advice[]).map((k) => ({ value: k, label: t(ADVICE[k]) })) },
              { name: "note", label: t("Why"), type: "textarea", required: true, minLength: REVIEW_TEXT.noteMin, maxLength: REVIEW_TEXT.noteMax },
            ]} />
          </Card>
        ) : null}
      </AppShell>
    );
  }
  // The conversation with the student: the claim's own approver and the sponsors have it. A second approver does not, and sees no card.
  const thread = await threadFor(getPool(), { claimId: v.claim.id, viewer: { personId: p.personId, role: v.as } }).catch((e: unknown) => { if (e instanceof MessageError) return null; throw e; });
  const c = v.claim, endpoint = `/api/approver/claims/${c.id}/decision`, asked = c.amountRequestedPaise ?? 0;
  // A post-check of an automatic approval (#55): open, it is what this person is here to do.
  const check = await postCheckPanel(getPool(), c);
  const checking = check !== null && check.outcome === null;
  const second = c.status === "awaiting_second_approval";
  const open = DECIDABLE.includes(c.status) || second;
  const back = checking && v.as === "sponsor" ? "/staff/sponsor/post-checks" : v.as === "sponsor" ? "/staff/sponsor/claims" : "/staff/approver";
  const approved = c.amountApprovedPaise ?? asked;
  // After payment: the advance's bill (check it, or give the one extension), staff notes, and a staged course's completion proof.
  const billOpen = c.claimType === "advance" && ["paid", "bill_overdue", "bill_submitted"].includes(c.status);
  const paid = billOpen ? await netPaid(getPool(), c.id) : null;
  const notes = billOpen || c.status === "bill_verified" ? await claimNotes(getPool(), c.id) : [];
  const proofReview = v.as === "sponsor" && c.status === "proof_submitted";
  const reflections = proofReview ? await listReflections(getPool(), c.id) : [];
  // Requirements v1.1: a course on the institute's dates, and the cost picture the student gave (FR-05, FR-07, FR-08).
  const plan = await planOf(getPool(), c.id);
  const hasTotal = v.details.totalCostPaise != null;
  return (
    <AppShell home="/staff" nav={staffNav(p.roles)} roleLabel={roleLabel(p.roles)}>
      <ClaimReviewSummary v={v} />
      {thread ? (
        <div className="stack" style={{ marginTop: "1rem" }}>
          <Card title={t("Messages with the student")}>
            <p className="muted">{t("This is how you reach the student: their phone number and email are not shown to you.")}</p>
            <MessageList messages={thread} empty={t("No messages yet.")} />
            <ApiForm endpoint={`/api/${v.as}/claims/${c.id}/messages`} submitLabel={t("Send message")} success={t("Sent.")}
              fields={[{ name: "body", label: t("Your message"), type: "textarea", required: true, maxLength: MESSAGE_LIMITS.bodyMax }]} />
          </Card>
        </div>
      ) : null}
      {checking ? (
        <div className="stack" style={{ marginTop: "1rem" }}>
          <Alert kind="info" title={t("Post-check")}><p>{t("This claim was approved automatically and chosen for a check. Would you have approved it? A failure flags the claim and the student (every later claim of theirs needs a person), and the sponsors decide what to recover.")}</p></Alert>
          <Card title={t("It should have been approved")}>
            <ApiForm endpoint={`/api/approver/claims/${c.id}/post-check`} submitLabel={t("Passed")} success={t("Recorded.")} then="redirect" redirectTo={back} fields={[
              { name: "outcome", label: "", type: "hidden", value: "passed" },
              { name: "note", label: t("Note (optional)"), type: "textarea", maxLength: 1000 },
            ]} />
          </Card>
          <Card title={t("It should not have been approved")}>
            <ApiForm endpoint={`/api/approver/claims/${c.id}/post-check`} submitLabel={t("Failed")} variant="danger" success={t("Recorded. The sponsors decide what to recover.")} then="redirect" redirectTo={back} fields={[
              { name: "outcome", label: "", type: "hidden", value: "failed" },
              { name: "note", label: t("What was wrong"), type: "textarea", required: true, maxLength: 1000 },
            ]} />
          </Card>
        </div>
      ) : null}
      {billOpen && paid ? (
        <div className="stack" style={{ marginTop: "1rem" }}>
          <Card title={t("The bill")}>
            <p>{t("Paid to the student: {paid}", { paid: formatRupees(paid.paidPaise - paid.returnedPaise) })}{c.status === "bill_overdue" ? <> <Badge tone="danger">{t("Overdue")}</Badge></> : null}</p>
            {c.status === "bill_submitted" ? (
              <div className="cols-2">
                <div>
                  <h3>{t("Bill checked")}</h3>
                  <p className="muted">{t("Enter the total on the bill. If it is less than paid, the sponsors decide how the rest comes back.")}</p>
                  <ApiForm endpoint={`/api/claims/${c.id}/bill/check`} submitLabel={t("Record the bill amount")} success={t("Recorded.")} fields={[
                    { name: "billPaise", label: t("Total on the bill (₹)"), type: "number", rupees: true, required: true },
                    { name: "note", label: t("Note (optional)"), type: "textarea", maxLength: 500 },
                  ]} />
                </div>
                <div>
                  <h3>{t("The bill does not fit")}</h3>
                  <ApiForm endpoint={`/api/claims/${c.id}/bill/check`} submitLabel={t("Mismatch")} variant="danger" success={t("Recorded. The student is asked for a correct bill.")} fields={[
                    { name: "mismatch", label: "", type: "hidden", value: "true", bool: true },
                    { name: "note", label: t("What is wrong"), type: "textarea", required: true, maxLength: 500 },
                  ]} />
                </div>
              </div>
            ) : (
              <>
                <p className="muted">{t("The student has not sent the bill yet.")}</p>
                <details className="more">
                  <summary>{t("Give the one extension")}</summary>
                  <ApiForm endpoint={`/api/claims/${c.id}/bill/extend`} submitLabel={t("Extend the bill date")} variant="secondary" success={t("Extended.")} fields={[
                    { name: "reason", label: t("Why"), type: "textarea", required: true, maxLength: 500 },
                  ]} />
                </details>
                {c.status === "bill_overdue" ? (
                  <details className="more">
                    <summary>{t("Follow up the money")}</summary>
                    <ApiForm endpoint={`/api/claims/${c.id}/recovery`} submitLabel={t("Save")} variant="secondary" success={t("Saved.")} fields={[
                      { name: "message", label: t("Message to the student (optional)"), type: "textarea", maxLength: 500 },
                      { name: "outcome", label: t("What came of it, for the record (optional)"), type: "textarea", maxLength: 500 },
                    ]} />
                  </details>
                ) : null}
              </>
            )}
          </Card>
        </div>
      ) : null}
      {notes.length > 0 ? (
        <div style={{ marginTop: "1rem" }}>
          <DataTable caption={t("Staff notes (the student does not see these)")} rowKey={(n) => `${n.at.toISOString()}-${n.kind}`} rows={notes} columns={[
            { header: t("When"), cell: (n) => fmtDate(n.at) },
            { header: t("What"), cell: (n) => t(n.kind.replaceAll("_", " ")) },
            { header: t("Note"), cell: (n) => n.text || "-" },
          ]} />
        </div>
      ) : null}
      {plan ? <Card title={t("Institute dates")}><PlanTable plan={plan} decided={c.amountApprovedPaise !== null} /></Card> : null}
      {proofReview ? (
        <div className="stack" style={{ marginTop: "1rem" }}>
          <Alert kind="info" title={t("Completion proof")}><p>{t("The student may send a completion certificate (under Documents), a learning reflection (below), or both. Look for an honest effort to find and work on a gap, not marks or a certificate alone. Verifying releases part 2 of the payment.")}</p>{plan ? <p>{t("This course is paid on the institute's dates: verifying releases the last part.")}</p> : null}</Alert>
          {reflections.map((r) => (
            <Card key={r.submittedAt.toISOString()} title={t("Learning reflection, sent {when}", { when: fmtDate(r.submittedAt) })}>
              {r.answers ? (
                <dl>{REFLECTION_KEYS.map((k) => <div key={k}><dt><strong>{t(REFLECTION_QUESTIONS[k])}</strong></dt><dd style={{ whiteSpace: "pre-wrap" }}>{r.answers![k]}</dd></div>)}</dl>
              ) : <p className="muted">{t("This reflection can no longer be read: the student's data was erased.")}</p>}
            </Card>
          ))}
          <div className="cols-2">
            <Card title={t("It shows real effort")}>
              <ApiForm endpoint={`/api/sponsor/claims/${c.id}/proof-review`} submitLabel={t("Verify and release part 2")} success={t("Verified.")} then="redirect" redirectTo="/staff/sponsor/claims" fields={[
                { name: "verified", label: "", type: "hidden", value: "true", bool: true },
                { name: "note", label: t("Note (optional)"), type: "textarea", maxLength: 500 },
              ]} />
            </Card>
            <Card title={t("It is not enough yet")}>
              <ApiForm endpoint={`/api/sponsor/claims/${c.id}/proof-review`} submitLabel={t("Send back to the student")} variant="danger" success={t("Sent back.")} then="redirect" redirectTo="/staff/sponsor/claims" fields={[
                { name: "verified", label: "", type: "hidden", value: "false", bool: true },
                { name: "note", label: t("What is wrong"), type: "textarea", required: true, maxLength: 500 },
              ]} />
            </Card>
          </div>
        </div>
      ) : null}
      {open ? (
        <div className="stack" style={{ marginTop: "1rem" }}>
          {second ? (
            <Alert kind="info" title={t("Second approval")}><p>{t("Someone else approved {amount} of the {asked} asked for. Confirm it or reject the claim.", { amount: formatRupees(approved), asked: formatRupees(asked) })}</p></Alert>
          ) : v.course ? (
            <Alert kind="info" title={t("A course claim: you decide it")}>
              <p>{plan
                ? t("It is paid on the institute's {n} dates: the share you approve is set aside now and split the same way over every date (see the table). The last part waits for the certificate or reflection.", { n: plan.parts.length })
                : v.course.staged
                ? t("It is paid in two parts: {pct}% when it is approved, the rest after the student's completion certificate.", { pct: v.course.firstPartPct })
                : t("It is a reimbursement of a course fee: the receipt and the completion certificate are with the documents.")}</p>
              {v.course.endDate ? <p>{t("The course ends on {date}.", { date: v.course.endDate })}</p> : null}
              <p>{t("If you approve more than {amount}, a different sponsor has to confirm it before it is paid. Up to that, your decision is final.", { amount: formatRupees(v.course.secondApprovalOverPaise) })}</p>
            </Alert>
          ) : v.as === "sponsor" ? (
            <Alert kind="info" title={t("No approver could take this claim")}><p>{t("If you approve it, a second sponsor or an approver must also approve.")}</p></Alert>
          ) : null}
          <Card title={second ? t("Confirm the approval") : t("Approve")}>
            <ApiForm endpoint={endpoint} submitLabel={t("Approve {amount}", { amount: formatRupees(second ? approved : asked) })} success={t("Approved.")} then="redirect" redirectTo={back} fields={[
              { name: "kind", label: "", type: "hidden", value: "approve" },
              // A second approval confirms the first decision, which already carries its rationale (FR-14).
              ...(second ? [] : exceptionFields(v, asked)),
            ]} />
          </Card>
          {second ? null : (
          <Card title={t("Approve part")}>
            <ApiForm endpoint={endpoint} submitLabel={t("Approve part")} success={t("Sent to the student to accept.")} then="redirect" redirectTo={back} fields={[
              { name: "kind", label: "", type: "hidden", value: "approve_part" },
              // With a total cost (FR-08) the decider gives a fixed amount OR a share of it, such as 60 for 60:40.
              { name: "amountRupees", label: t("Amount to approve (₹)"), type: "number", step: "0.01", required: !hasTotal, hint: hasTotal ? t("Or leave it empty and give a share below.") : undefined },
              ...(hasTotal ? [{ name: "sharePct", label: t("Or a share of the total cost {total} (%)", { total: formatRupees(v.details.totalCostPaise!) }), type: "number" as const, step: "1", min: "1", hint: t("For example 60 for 60:40. The amount is worked out from it.") }] : []),
              { name: "note", label: t("Why only part"), type: "textarea", required: true, maxLength: 1000 },
              ...exceptionFields(v, undefined),
            ]} />
          </Card>
          )}
          <Card title={t("Reject")}>
            <ApiForm endpoint={endpoint} submitLabel={t("Reject")} variant="danger" success={t("Rejected.")} then="redirect" redirectTo={back} fields={[
              { name: "kind", label: "", type: "hidden", value: "reject" },
              { name: "reason", label: t("Reason"), type: "select", required: true, options: Object.entries(REJECT_REASONS).map(([value, label]) => ({ value, label: t(label) })) },
              { name: "note", label: t("Explain to the student"), type: "textarea", required: true, maxLength: 1000 },
              ...(second ? [] : exceptionFields(v, null)),
            ]} />
          </Card>
          {c.status !== "appealed" && !second ? (
            <Card title={t("Ask for information")}>
              <ApiForm endpoint={endpoint} submitLabel={t("Ask the student")} variant="secondary" success={t("Sent to the student.")} then="redirect" redirectTo={back} fields={[
                { name: "kind", label: "", type: "hidden", value: "ask_info" },
                { name: "question", label: t("What do you need?"), type: "textarea", required: true, maxLength: 1000 },
              ]} />
            </Card>
          ) : null}
          {c.status !== "appealed" && !second ? (
            <Card title={t("Decide later")}>
              <p className="muted">{t("For example when the fund is short of money now, or the student's situation will be clearer soon. The claim comes back to this queue on the date you choose; the student is told why. No money is set aside meanwhile.")}</p>
              <ApiForm endpoint={endpoint} submitLabel={t("Defer the decision")} variant="secondary" success={t("Deferred. The student has been told.")} then="redirect" redirectTo={back} fields={[
                { name: "kind", label: "", type: "hidden", value: "defer" },
                { name: "until", label: t("Look at it again on"), type: "date", required: true },
                { name: "note", label: t("Why, in words the student will read"), type: "textarea", required: true, maxLength: 1000 },
              ]} />
            </Card>
          ) : null}
          {v.as === "approver" ? <Card title={t("Conflict of interest")}>
            <ApiForm endpoint={endpoint} submitLabel={t("I have a conflict: give it to someone else")} variant="secondary" success={t("Recorded. The claim goes to another approver.")} then="redirect" redirectTo={back} fields={[
              { name: "kind", label: "", type: "hidden", value: "conflict" },
              { name: "note", label: t("What the conflict is"), type: "textarea", required: true, maxLength: 1000 },
            ]} />
          </Card> : null}
        </div>
      ) : null}
    </AppShell>
  );
}
