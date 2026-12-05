import { notFound } from "next/navigation";
import { z } from "zod";
import { t } from "@/i18n";
import { Alert, Badge, Card, LinkButton, PageHeader, fmtDate } from "@/components/ui";
import { AppShell } from "@/components/shell";
import { ClaimWizard } from "@/components/client/claim-wizard";
import { ClaimError } from "@/lib/claims";
import { getDraftView } from "@/lib/claim-form";
import { toWizardCategory, toWizardDraft } from "@/lib/claim-form-view";
import { STATUS_LABELS } from "@/lib/claim-status";
import { CURRENT_DECLARATION, declarationText } from "@/lib/declaration";
import { getPool } from "@/lib/db";
import { formatRupees } from "@/lib/money";
import { requireStudent } from "@/lib/page-auth";

export const dynamic = "force-dynamic";
export const metadata = { title: "My claim" };

export default async function MyClaim({ params }: { params: Promise<{ id: string }> }) {
  const p = await requireStudent();
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) notFound();
  const db = getPool();
  const view = await getDraftView(db, id, p.personId).catch((e) => { if (e instanceof ClaimError) return null; throw e; });
  if (!view) notFound(); // someone else's claim looks exactly like one that is not there
  const { claim } = view;
  return (
    <AppShell home="/student" nav={[{ href: "/student", label: t("Home") }]} roleLabel={t("Student")}>
      <PageHeader title={`${t("Claim")} ${claim.ref}`} subtitle={view.category.name} />
      {claim.status === "draft"
        ? <ClaimWizard categories={[toWizardCategory(view.category)]} declaration={{ version: CURRENT_DECLARATION, paragraphs: declarationText(CURRENT_DECLARATION)! }} draft={await toWizardDraft(db, view)} />
        : (
          <div className="stack">
            <Card title={t("Status")}>
              <p><Badge tone={claim.status === "rejected" || claim.status === "cancelled" || claim.status === "expired" ? "danger" : "info"}>{t(STATUS_LABELS[claim.status])}</Badge></p>
              <p>{formatRupees(claim.amountRequestedPaise ?? 0)} · {view.details.purpose}</p>
              {claim.submittedAt ? <p className="muted">{t("Submitted on {when}", { when: fmtDate(claim.submittedAt) })}</p> : null}
            </Card>
            <Alert kind="info" title={t("The full history of this claim is coming soon.")} />
            <p><LinkButton href="/student" variant="secondary">{t("Back to home")}</LinkButton></p>
          </div>
        )}
    </AppShell>
  );
}
