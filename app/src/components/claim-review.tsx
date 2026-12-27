import { t } from "@/i18n";
import { Alert, Badge, Card, DataTable, PageHeader, fmtDate } from "@/components/ui";
import type { FieldDef } from "@/components/client/api-form";
import { ClaimRequestCard } from "@/components/claim-views";
import { DOCUMENT_WORDS } from "@/lib/claim-documents";
import { STATUS_LABELS } from "@/lib/claim-status";
import type { DocumentKind } from "@/lib/domain";
import { EXCEPTION_REASONS, RATIONALE, exceptionReasons, reasonWords } from "@/lib/exceptions";
import { formatRupees } from "@/lib/money";
import { ADVICE } from "@/lib/reviewers";
import type { ReviewView, ViewerRole } from "@/lib/review";

/**
 * What everyone who opens a claim to decide or advise on it reads (review.ts `reviewClaim`): the student, the request,
 * the documents, open bills, past claims, exceptional decisions already made, and reviewers' advice. One component, so
 * the approver's, the sponsor's and the reviewer's views never drift apart.
 */
export function ClaimReviewSummary({ v }: { v: ReviewView & { as: ViewerRole } }) {
  const c = v.claim;
  return (
    <>
      <PageHeader title={`${c.ref}: ${formatRupees(c.amountRequestedPaise ?? 0)}`} subtitle={`${v.categoryName} - ${t(c.claimType)} - ${t(STATUS_LABELS[c.status])}${v.dueAt ? ` - ${t("decide by {when}", { when: fmtDate(v.dueAt) })}` : ""}`} />
      {v.ask ? <Alert kind="info" title={t("A sponsor asks your advice")}><p style={{ whiteSpace: "pre-wrap" }}>{v.ask.question}</p><p className="muted">{t("You advise; you do not decide. Only this claim is open to you, while this question is open.")}</p></Alert> : null}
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
          {v.as === "reviewer" ? null : <p className="muted">{t("Bank")}: {v.student.bankLast4 ? `••••${v.student.bankLast4}` : t("not verified")}</p>}
        </Card>
        <ClaimRequestCard request={v.details} showEmergencyKind={false}>
          <p className="muted">{t("Typical")} {formatRupees(v.typicalPaise)} - {t("Max")} {formatRupees(v.categoryMaxPaise)} - {t("allowance left")} {formatRupees(v.allowanceLeftPaise)}</p>
        </ClaimRequestCard>
        <Card title={t("Documents")}>
          {v.documents.length === 0 ? <p className="muted">{t("None attached.")}</p> : <ul>{v.documents.map((d) => {
            const name = t(DOCUMENT_WORDS[d.kind as DocumentKind] ?? d.kind);
            return <li key={d.versionId}>{d.scanStatus === "clean" ? <a href={`/staff/approver/claims/${c.id}/documents/${d.versionId}`}>{name} (v{d.version})</a> : <>{name} (v{d.version}) <Badge tone="warn">{t(d.scanStatus)}</Badge></>}</li>;
          })}</ul>}
          <p className="muted">{t("Opened in the watermarked viewer: your name and the time are on every page, and each opening is recorded.")}</p>
        </Card>
      </div>
      <div className="stack" style={{ marginTop: "1rem" }}>
        {v.reviews.length > 0 ? (
          <DataTable caption={t("Reviewers' advice")} rowKey={(r) => r.id} rows={v.reviews} columns={[
            { header: t("Reviewer"), cell: (r) => r.reviewerName },
            { header: t("Asked"), cell: (r) => <>{fmtDate(r.askedAt)}<br /><span className="muted">{r.question}</span></> },
            { header: t("Advice"), cell: (r) => (r.advice ? <><Badge tone={r.advice === "approve" ? "ok" : r.advice === "decline" ? "danger" : "info"}>{t(ADVICE[r.advice])}</Badge> {r.adviceNote}</> : r.withdrawnAt ? <span className="muted">{t("Withdrawn")}</span> : <span className="muted">{t("Waiting")}</span>) },
          ]} />
        ) : null}
        {v.exceptions.length > 0 ? (
          <DataTable caption={t("Exceptional decisions")} rowKey={(x) => `${x.decidedAt.toISOString()}${x.toStatus}`} rows={v.exceptions} columns={[
            { header: t("When"), cell: (x) => fmtDate(x.decidedAt) },
            { header: t("Decision"), cell: (x) => `${t(STATUS_LABELS[x.toStatus as keyof typeof STATUS_LABELS] ?? x.toStatus)}${x.amountPaise !== null ? ` ${formatRupees(x.amountPaise)}` : ""}` },
            { header: t("Why exceptional"), cell: (x) => x.reasons.map((r) => t(EXCEPTION_REASONS[r])).join("; ") },
            { header: t("Rationale"), cell: (x) => x.rationale },
          ]} />
        ) : null}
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
    </>
  );
}

/**
 * FR-14 fields for a decision form: mark it exceptional, and the rationale. `amountPaise` is what the form approves (null
 * for a rejection, undefined when the decider types the amount): when the rules already make it exceptional, the reasons
 * are said and the rationale is required; otherwise it is asked only if they mark it.
 */
export function exceptionFields(v: ReviewView, amountPaise: number | null | undefined): FieldDef[] {
  const reasons = amountPaise === undefined ? [] : exceptionReasons(v.exceptionFacts, amountPaise, false);
  return [
    ...(reasons.length > 0 ? [] : [{ name: "exceptional", label: t("Mark this decision exceptional"), type: "checkbox" as const, hint: t("For a decision outside the usual rules. Your rationale is kept with the claim.") }]),
    { name: "exceptionRationale", label: reasons.length > 0 ? t("Why: this decision is exceptional ({why})", { why: reasonWords(reasons, v.exceptionFacts).map((w) => t(w)).join("; ") }) : t("Rationale for an exceptional decision"),
      type: "textarea", required: reasons.length > 0, minLength: reasons.length > 0 ? RATIONALE.min : undefined, maxLength: RATIONALE.max,
      hint: amountPaise === undefined ? t("Needed if the amount is more than the allowance left, the whole cost, or the claim is flagged.") : undefined },
  ];
}
