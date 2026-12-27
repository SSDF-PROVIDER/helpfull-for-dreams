import { notFound } from "next/navigation";
import { t } from "@/i18n";
import { Card, DataTable, LinkButton, PageHeader, fmtDate } from "@/components/ui";
import { AppShell, roleLabel, staffNav } from "@/components/shell";
import { ActionButton } from "@/components/client/action-button";
import { ApiForm } from "@/components/client/api-form";
import { ClaimRequestCard, PlanTable } from "@/components/claim-views";
import { Badge } from "@/components/ui";
import { getCategoryVersion } from "@/lib/categories";
import { claimRequest } from "@/lib/claim-lists";
import { getClaim } from "@/lib/claims";
import { STATUS_LABELS } from "@/lib/claim-status";
import { getPool } from "@/lib/db";
import { planOf } from "@/lib/instalments";
import { AFTER_APPROVAL, laterSupportForClaim } from "@/lib/later-support";
import { formatRupees } from "@/lib/money";
import { requireStaff } from "@/lib/page-auth";
import { accessOf } from "@/lib/review";
import { ADVICE, ASKABLE, REVIEW_TEXT, activeReviewers, reviewsOfClaim } from "@/lib/reviewers";
import { EXCEPTION_REASONS, exceptionalDecisions } from "@/lib/exceptions";
import { canTrace, claimTrace } from "@/lib/trace";
import type { TraceItem } from "@/lib/trace";

export const dynamic = "force-dynamic";
export const metadata = { title: "Claim trace" };

const KIND: Record<TraceItem["kind"], string> = { claim: "Status", assignment: "Assignment", document: "Document", payment: "Payment", return: "Return", ledger: "Ledger" };

export default async function ClaimTracePage({ params }: { params: Promise<{ id: string }> }) {
  const p = await requireStaff();
  if (!canTrace(p.roles)) notFound();
  const { id } = await params;
  const tr = await claimTrace(getPool(), p, id);
  if (!tr) notFound();
  const c = tr.claim;
  const request = await claimRequest(getPool(), c.id);
  // Waiting for this person (a sponsor's queue, a second approval, a post-check): the review page has the decision.
  const claim = await getClaim(getPool(), c.id);
  const canAct = claim !== null && (await accessOf(getPool(), claim, p)) !== null;
  // Requirements v1.1: a course on institute dates (a sponsor records a moved date), and possible later support (FR-09).
  const sponsor = p.roles.includes("sponsor");
  const health = claim !== null && (await getCategoryVersion(getPool(), claim.categoryVersionId))?.health === true;
  const plan = await planOf(getPool(), c.id);
  const later = sponsor ? await laterSupportForClaim(getPool(), c.id) : [];
  const decided = c.amountApprovedPaise !== null;
  const beingPaid = !["draft", "rejected", "cancelled", "expired", "settled", "returned", "adjusted", "written_off"].includes(c.status);
  // Any claim the fund approved, by a person or automatically (an automatic approval stores no approved amount).
  const canPropose = sponsor && !health && AFTER_APPROVAL.includes(c.status);
  // Requirements v1.1: reviewers' advice (section 2) and exceptional decisions (FR-14), for the sponsors.
  const reviews = sponsor ? await reviewsOfClaim(getPool(), c.id) : [];
  const reviewers = sponsor && !health && ASKABLE.includes(c.status) ? await activeReviewers(getPool()) : [];
  const exceptions = sponsor ? await exceptionalDecisions(getPool(), { claimId: c.id }) : [];
  return (
    <AppShell home="/staff" nav={staffNav(p.roles)} roleLabel={roleLabel(p.roles)}>
      <PageHeader title={t("Trace: {ref}", { ref: c.ref })} subtitle={t("Everything that happened to this claim, oldest first.")} />
      <div className="stack">
        {canAct ? <p><LinkButton href={`/staff/approver/claims/${c.id}`}>{t("Open the review page")}</LinkButton></p> : null}
        <div className="grid">
          <Card title={c.ref}>
            <dl>
              <dt>{t("Student")}</dt><dd>{c.studentName ?? t("Not shown to your role")}</dd>
              <dt>{t("Category")}</dt><dd>{c.categoryName} (v{c.categoryVersion}), {c.claimType}</dd>
              <dt>{t("Rules")}</dt><dd>v{c.ruleVersion}</dd>
              <dt>{t("Asked")}</dt><dd>{c.amountRequestedPaise === null ? "-" : formatRupees(c.amountRequestedPaise)}</dd>
              <dt>{t("Approved")}</dt><dd>{c.amountApprovedPaise === null ? "-" : formatRupees(c.amountApprovedPaise)}</dd>
              <dt>{t("Now")}</dt><dd>{STATUS_LABELS[c.status]}</dd>
            </dl>
          </Card>
          <ClaimRequestCard request={request} />
        </div>
        {plan ? (
          <Card title={t("Institute dates")}>
            <PlanTable plan={plan} decided={decided} />
            {sponsor && beingPaid && plan.parts.some((x) => !x.paid) ? (
              <details className="more">
                <summary>{t("The institute moved a date")}</summary>
                <ApiForm endpoint={`/api/sponsor/claims/${c.id}/instalments`} submitLabel={t("Record the new date")} success={t("Recorded.")} fields={[
                  { name: "partNo", label: t("Part"), type: "select", required: true, numeric: true, options: plan.parts.filter((x) => !x.paid).map((x) => ({ value: String(x.no), label: `${x.no}: ${x.dueOn}` })) },
                  { name: "dueOn", label: t("New date"), type: "date", required: true },
                  { name: "reason", label: t("Why (for the record)"), type: "textarea", required: true, maxLength: 300 },
                ]} />
              </details>
            ) : null}
          </Card>
        ) : null}
        {sponsor && (later.length > 0 || canPropose) ? (
          <Card title={t("Possible later support")}>
            <p className="muted">{t("Not a promise and not set aside. If a sponsor approves it, the student sends a new claim for it, which is decided and paid like any other.")}</p>
            {later.map((l) => (
              <div key={l.id} className="stack" style={{ marginBottom: "1rem" }}>
                <p><strong>{formatRupees(l.amountPaise)}</strong> {t("in {category}, if {condition}", { category: l.categoryName, condition: l.condition })} <Badge tone={l.status === "approved" ? "ok" : l.status === "proposed" ? "info" : "neutral"}>{t(l.status)}</Badge>{l.usedBy ? <> {t("claimed with {ref}", { ref: l.usedBy.ref })}</> : null}</p>
                {l.decisionNote ? <p className="muted">{l.decisionNote}</p> : null}
                {l.status === "proposed" ? (
                  <div className="row">
                    {/* A different sponsor approves; the only sponsor may approve their own (the server checks). */}
                    <ActionButton endpoint={`/api/sponsor/later-support/${l.id}`} body={{ decision: "approve" }} label={t("Approve it")} successText={t("Approved. The student has been told.")} />
                    <ActionButton endpoint={`/api/sponsor/later-support/${l.id}`} body={{ decision: "decline" }} askReason reasonField="note" reasonLabel={t("Why not (the student reads it)")} label={t("Decline")} variant="secondary" successText={t("Declined.")} />
                    {l.proposedBy === p.personId ? <ActionButton endpoint={`/api/sponsor/later-support/${l.id}`} body={{ decision: "withdraw" }} label={t("Withdraw")} variant="ghost" successText={t("Withdrawn.")} /> : null}
                  </div>
                ) : null}
              </div>
            ))}
            {canPropose ? (
              <details className="more">
                <summary>{t("Note possible later support")}</summary>
                <ApiForm endpoint={`/api/sponsor/claims/${c.id}/later-support`} submitLabel={t("Note it")} success={t("Noted. The student is told it is not a promise.")} fields={[
                  { name: "amountPaise", label: t("Up to (₹)"), type: "number", rupees: true, required: true },
                  { name: "condition", label: t("It depends on (the student reads this)"), type: "textarea", required: true, maxLength: 500, hint: t("For example: after the learning review at the end of the course") },
                ]} />
              </details>
            ) : null}
          </Card>
        ) : null}
        {sponsor && (reviews.length > 0 || reviewers.length > 0) ? (
          <Card title={t("Reviewers' advice")}>
            <p className="muted">{t("A reviewer reads only this claim, while your question is open, and advises. They decide nothing. Never a health claim.")}</p>
            {reviews.map((r) => (
              <div key={r.id} className="stack" style={{ marginBottom: "1rem" }}>
                <p><strong>{r.reviewerName}</strong> · {fmtDate(r.askedAt)}: {r.question}</p>
                {r.advice ? <p><Badge tone={r.advice === "approve" ? "ok" : r.advice === "decline" ? "danger" : "info"}>{t(ADVICE[r.advice])}</Badge> {r.adviceNote}</p>
                  : r.withdrawnAt ? <p className="muted">{t("Withdrawn")}</p>
                  : <div className="row"><span className="muted">{t("Waiting for the advice")}</span> <ActionButton endpoint={`/api/sponsor/reviews/${r.id}`} method="DELETE" label={t("Withdraw the question")} variant="ghost" successText={t("Withdrawn.")} /></div>}
              </div>
            ))}
            {reviewers.length > 0 ? (
              <details className="more">
                <summary>{t("Ask a reviewer")}</summary>
                <ApiForm endpoint={`/api/sponsor/claims/${c.id}/reviewers`} submitLabel={t("Ask")} success={t("Asked. The reviewer has been told.")} fields={[
                  { name: "reviewerPersonId", label: t("Reviewer"), type: "select", required: true, options: reviewers.map((r) => ({ value: r.personId, label: r.name })) },
                  { name: "question", label: t("What would you like advice on?"), type: "textarea", required: true, maxLength: REVIEW_TEXT.questionMax },
                ]} />
              </details>
            ) : null}
          </Card>
        ) : null}
        {exceptions.length > 0 ? (
          <Card title={t("Exceptional decisions")}>
            <ul>{exceptions.map((x) => <li key={x.decidedAt.toISOString()}>{fmtDate(x.decidedAt)}: {t(STATUS_LABELS[x.toStatus as keyof typeof STATUS_LABELS] ?? x.toStatus)}{x.amountPaise !== null ? ` ${formatRupees(x.amountPaise)}` : ""} ({x.reasons.map((r) => t(EXCEPTION_REASONS[r])).join("; ")}). {x.rationale}</li>)}</ul>
          </Card>
        ) : null}
        <DataTable<TraceItem> caption={t("History")} rows={tr.items} rowKey={(r) => `${r.at.getTime()}-${r.kind}-${r.text}`} empty={t("Nothing recorded yet.")} columns={[
          { header: t("When"), cell: (r) => fmtDate(r.at) },
          { header: t("What"), cell: (r) => <><span className="muted">{t(KIND[r.kind])}</span> {r.text}</> },
          { header: t("Who"), cell: (r) => r.by ?? "-" },
          { header: t("Details"), cell: (r) => (r.detail ? <span className="mono">{r.detail}</span> : "-") },
        ]} />
        <p><a href={`/staff/audit?entity=${c.id}`}>{t("This claim in the audit log")}</a> · <a href="/staff/audit">{t("Check the audit chain")}</a> · <a href="/staff/trace">{t("New search")}</a> · <a href="/staff/claims">{t("All claims")}</a></p>
      </div>
    </AppShell>
  );
}
