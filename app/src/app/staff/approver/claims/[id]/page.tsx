import { notFound } from "next/navigation";
import { t } from "@/i18n";
import { Alert, Badge, Card, DataTable, PageHeader, fmtDate } from "@/components/ui";
import { AppShell, roleLabel, staffNav } from "@/components/shell";
import { ApiForm } from "@/components/client/api-form";
import { MessageList } from "@/components/message-list";
import { isClaimId } from "@/lib/claims";
import { STATUS_LABELS } from "@/lib/claim-status";
import { getPool } from "@/lib/db";
import { DomainError } from "@/lib/domain-error";
import { MESSAGE_LIMITS, MessageError, threadFor } from "@/lib/messaging";
import { formatRupees } from "@/lib/money";
import { requireStaff } from "@/lib/page-auth";
import { postCheckPanel } from "@/lib/post-checks";
import { DECIDABLE, REJECT_REASONS, reviewClaim } from "@/lib/review";

export const dynamic = "force-dynamic";
export const metadata = { title: "Review a claim" };

export default async function ReviewClaim({ params }: { params: Promise<{ id: string }> }) {
  const p = await requireStaff({ roles: ["approver", "sponsor"] });
  const { id } = await params;
  if (!isClaimId(id)) notFound();
  const v = await reviewClaim(getPool(), { claimId: id, personId: p.personId, roles: p.roles }).catch((e: unknown) => {
    if (e instanceof DomainError) notFound();
    throw e;
  });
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
  return (
    <AppShell home="/staff" nav={staffNav(p.roles)} roleLabel={roleLabel(p.roles)}>
      <PageHeader title={`${c.ref}: ${formatRupees(asked)}`} subtitle={`${v.categoryName} - ${t(c.claimType)} - ${t(STATUS_LABELS[c.status])}${v.dueAt ? ` - ${t("decide by {when}", { when: fmtDate(v.dueAt) })}` : ""}`} />
      {v.emergency ? <Alert kind="warning" title={t("Emergency")}><p>{t("Never blocked by open bills; check them below.")}{v.details.emergencyKind ? ` ${t("Kind")}: ${t(v.details.emergencyKind)}` : ""}</p></Alert> : null}
      {v.flags.length > 0 || v.student.flagged ? (
        <Alert kind="warning" title={t("Flags")}>
          <ul>
            {v.student.flagged ? <li>{t("This student is flagged: every claim is checked by a person.")}</li> : null}
            {v.flags.map((f, i) => <li key={i}>{f.detail}{f.matchedRef ? ` (${f.matchedRef})` : ""}</li>)}
          </ul>
        </Alert>
      ) : null}
      <div className="grid" style={{ marginTop: "1rem" }}>
        <Card title={t("Student")}>
          <p>{v.student.name ?? "?"} - {v.student.studentId ?? "?"}</p>
          <p className="muted">{t("Bank")}: {v.student.bankLast4 ? `••••${v.student.bankLast4}` : t("not verified")}</p>
        </Card>
        <Card title={t("Claim")}>
          <p>{v.details.purpose || "-"}</p>
          {v.details.vendor || v.details.billNumber ? <p className="muted">{[v.details.vendor, v.details.billNumber, v.details.billDate].filter(Boolean).join(" - ")}</p> : null}
          {v.details.items.length > 0 ? <ul>{v.details.items.map((x, i) => <li key={i}>{x.description}: {formatRupees(x.amountPaise)}</li>)}</ul> : null}
          <p className="muted">{t("Typical")} {formatRupees(v.typicalPaise)} - {t("Max")} {formatRupees(v.categoryMaxPaise)} - {t("allowance left")} {formatRupees(v.allowanceLeftPaise)}</p>
        </Card>
        <Card title={t("Documents")}>
          {v.documents.length === 0 ? <p className="muted">{t("None attached.")}</p> : <ul>{v.documents.map((d) => <li key={d.versionId}>{d.scanStatus === "clean" ? <a href={`/staff/approver/claims/${c.id}/documents/${d.versionId}`}>{t(d.kind)} (v{d.version})</a> : <>{t(d.kind)} (v{d.version}) <Badge tone="warn">{t(d.scanStatus)}</Badge></>}</li>)}</ul>}
          <p className="muted">{t("Opened in the watermarked viewer: your name and the time are on every page, and each opening is recorded.")}</p>
        </Card>
      </div>
      <div className="stack" style={{ marginTop: "1rem" }}>
        <DataTable caption={t("Open bills")} rowKey={(r) => r.ref} rows={v.openBills} empty={t("No open bills.")} columns={[
          { header: t("Claim"), cell: (r) => r.ref },
          { header: t("Status"), cell: (r) => (r.overdue ? <Badge tone="danger">{t("Overdue")}</Badge> : t(STATUS_LABELS[r.status])) },
          { header: t("Due"), cell: (r) => fmtDate(r.dueAt) },
        ]} />
        <DataTable caption={t("Past claims")} rowKey={(r) => r.ref} rows={v.pastClaims} empty={t("No past claims.")} columns={[
          { header: t("Claim"), cell: (r) => r.ref },
          { header: t("Category"), cell: (r) => r.categoryName },
          { header: t("Amount"), cell: (r) => (r.amountPaise === null ? "-" : formatRupees(r.amountPaise)) },
          { header: t("Status"), cell: (r) => t(STATUS_LABELS[r.status]) },
          { header: t("Submitted"), cell: (r) => fmtDate(r.submittedAt) },
        ]} />
      </div>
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
      {open ? (
        <div className="stack" style={{ marginTop: "1rem" }}>
          {second ? (
            <Alert kind="info" title={t("Second approval")}><p>{t("Someone else approved {amount} of the {asked} asked for. Confirm it or reject the claim.", { amount: formatRupees(approved), asked: formatRupees(asked) })}</p></Alert>
          ) : v.course ? (
            <Alert kind="info" title={t("A course claim: you decide it")}>
              <p>{v.course.staged
                ? t("It is paid in two parts: {pct}% when it is approved, the rest after the student's completion certificate.", { pct: v.course.firstPartPct })
                : t("It is a reimbursement of a course fee: the receipt and the completion certificate are with the documents.")}</p>
              {v.course.endDate ? <p>{t("The course ends on {date}.", { date: v.course.endDate })}</p> : null}
              <p>{t("If you approve more than {amount}, a different sponsor has to confirm it before it is paid. Up to that, your decision is final.", { amount: formatRupees(v.course.secondApprovalOverPaise) })}</p>
            </Alert>
          ) : v.as === "sponsor" ? (
            <Alert kind="info" title={t("No approver could take this claim")}><p>{t("If you approve it, a second sponsor or an approver must also approve.")}</p></Alert>
          ) : null}
          <Card title={second ? t("Confirm the approval") : t("Approve")}>
            <ApiForm endpoint={endpoint} submitLabel={t("Approve {amount}", { amount: formatRupees(second ? approved : asked) })} success={t("Approved.")} then="redirect" redirectTo={back} fields={[{ name: "kind", label: "", type: "hidden", value: "approve" }]} />
          </Card>
          {second ? null : (
          <Card title={t("Approve part")}>
            <ApiForm endpoint={endpoint} submitLabel={t("Approve part")} success={t("Sent to the student to accept.")} then="redirect" redirectTo={back} fields={[
              { name: "kind", label: "", type: "hidden", value: "approve_part" },
              { name: "amountRupees", label: t("Amount to approve (₹)"), type: "number", step: "0.01", required: true },
              { name: "note", label: t("Why only part"), type: "textarea", required: true, maxLength: 1000 },
            ]} />
          </Card>
          )}
          <Card title={t("Reject")}>
            <ApiForm endpoint={endpoint} submitLabel={t("Reject")} variant="danger" success={t("Rejected.")} then="redirect" redirectTo={back} fields={[
              { name: "kind", label: "", type: "hidden", value: "reject" },
              { name: "reason", label: t("Reason"), type: "select", required: true, options: Object.entries(REJECT_REASONS).map(([value, label]) => ({ value, label: t(label) })) },
              { name: "note", label: t("Explain to the student"), type: "textarea", required: true, maxLength: 1000 },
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
