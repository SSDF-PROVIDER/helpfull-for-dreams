import { notFound } from "next/navigation";
import { t } from "@/i18n";
import { Alert, Badge, Card, DataTable, PageHeader, fmtDate } from "@/components/ui";
import { AppShell, roleLabel, staffNav } from "@/components/shell";
import { ApiForm } from "@/components/client/api-form";
import { isClaimId } from "@/lib/claims";
import { STATUS_LABELS } from "@/lib/claim-status";
import { getPool } from "@/lib/db";
import { DomainError } from "@/lib/domain-error";
import { formatRupees } from "@/lib/money";
import { requireStaff } from "@/lib/page-auth";
import { DECIDABLE, REJECT_REASONS, reviewClaim } from "@/lib/review";

export const dynamic = "force-dynamic";
export const metadata = { title: "Review a claim" };

export default async function ReviewClaim({ params }: { params: Promise<{ id: string }> }) {
  const p = await requireStaff({ roles: ["approver"] });
  const { id } = await params;
  if (!isClaimId(id)) notFound();
  const v = await reviewClaim(getPool(), { claimId: id, approverPersonId: p.personId }).catch((e: unknown) => {
    if (e instanceof DomainError) notFound();
    throw e;
  });
  const c = v.claim, endpoint = `/api/approver/claims/${c.id}/decision`, asked = c.amountRequestedPaise ?? 0;
  const open = DECIDABLE.includes(c.status);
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
          {v.documents.length === 0 ? <p className="muted">{t("None attached.")}</p> : <ul>{v.documents.map((d) => <li key={d.versionId}>{t(d.kind)} (v{d.version}) {d.scanStatus === "clean" ? null : <Badge tone="warn">{t(d.scanStatus)}</Badge>}</li>)}</ul>}
          <p className="muted">{t("The document viewer comes with the watermarked viewer.")}</p>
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
      {open ? (
        <div className="stack" style={{ marginTop: "1rem" }}>
          <Card title={t("Approve")}>
            <ApiForm endpoint={endpoint} submitLabel={t("Approve {amount}", { amount: formatRupees(asked) })} success={t("Approved.")} then="redirect" redirectTo="/staff/approver" fields={[{ name: "kind", label: "", type: "hidden", value: "approve" }]} />
          </Card>
          <Card title={t("Approve part")}>
            <ApiForm endpoint={endpoint} submitLabel={t("Approve part")} success={t("Sent to the student to accept.")} then="redirect" redirectTo="/staff/approver" fields={[
              { name: "kind", label: "", type: "hidden", value: "approve_part" },
              { name: "amountRupees", label: t("Amount to approve (₹)"), type: "number", step: "0.01", required: true },
              { name: "note", label: t("Why only part"), type: "textarea", required: true, maxLength: 1000 },
            ]} />
          </Card>
          <Card title={t("Reject")}>
            <ApiForm endpoint={endpoint} submitLabel={t("Reject")} variant="danger" success={t("Rejected.")} then="redirect" redirectTo="/staff/approver" fields={[
              { name: "kind", label: "", type: "hidden", value: "reject" },
              { name: "reason", label: t("Reason"), type: "select", required: true, options: Object.entries(REJECT_REASONS).map(([value, label]) => ({ value, label: t(label) })) },
              { name: "note", label: t("Explain to the student"), type: "textarea", required: true, maxLength: 1000 },
            ]} />
          </Card>
          {c.status !== "appealed" ? (
            <Card title={t("Ask for information")}>
              <ApiForm endpoint={endpoint} submitLabel={t("Ask the student")} variant="secondary" success={t("Sent to the student.")} then="redirect" redirectTo="/staff/approver" fields={[
                { name: "kind", label: "", type: "hidden", value: "ask_info" },
                { name: "question", label: t("What do you need?"), type: "textarea", required: true, maxLength: 1000 },
              ]} />
            </Card>
          ) : null}
          <Card title={t("Conflict of interest")}>
            <ApiForm endpoint={endpoint} submitLabel={t("I have a conflict: give it to someone else")} variant="secondary" success={t("Recorded. The claim goes to another approver.")} then="redirect" redirectTo="/staff/approver" fields={[
              { name: "kind", label: "", type: "hidden", value: "conflict" },
              { name: "note", label: t("What the conflict is"), type: "textarea", required: true, maxLength: 1000 },
            ]} />
          </Card>
        </div>
      ) : null}
    </AppShell>
  );
}
