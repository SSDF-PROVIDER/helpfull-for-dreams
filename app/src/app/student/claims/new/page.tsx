import { z } from "zod";
import { t } from "@/i18n";
import { Alert, EmptyState, LinkButton, PageHeader } from "@/components/ui";
import { AppShell } from "@/components/shell";
import { ClaimWizard } from "@/components/client/claim-wizard";
import { CURRENT_DECLARATION, declarationText } from "@/lib/declaration";
import { getPool } from "@/lib/db";
import { blocksFor } from "@/lib/claim-checks";
import { emergencyStillOpen, loadWizardContext } from "@/lib/claim-form-view";
import { requireStudent } from "@/lib/page-auth";

export const dynamic = "force-dynamic";
export const metadata = { title: "New claim" };

export default async function NewClaim({ searchParams }: { searchParams: Promise<{ category?: string; later?: string }> }) {
  const p = await requireStudent();
  const db = getPool();
  const { wizardCategories: categories, facts, terms } = await loadWizardContext(db, p.personId);
  const blocks = blocksFor(facts); // what blocks every claim; what blocks only some kinds is shown on the form
  const q = await searchParams;
  const start = z.string().uuid().safeParse(q.category);
  // A claim for approved later support (requirements v1.1, FR-09): the server checks it is the student's and still unclaimed.
  const later = z.string().uuid().safeParse(q.later);
  return (
    <AppShell home="/student" nav={[{ href: "/student", label: t("Home") }]} roleLabel={t("Student")}>
      <PageHeader title={t("New claim")} subtitle={t("Take your time: your draft is saved, and nothing is sent until you accept the declaration at the end.")} />
      {!facts.eligible.ok
        ? <Alert kind="warning" title={t("You cannot start a new claim.")}><p>{facts.eligible.reason}</p></Alert>
        : categories.length === 0
          ? <EmptyState title={t("Claims are not open yet.")}>{t("The fund has not added any categories. Please check again soon.")}</EmptyState>
          : (
            <div className="stack">
              {blocks.map((b) => (
                <Alert key={b.code} kind="warning" title={b.message}>{b.action ? <p><LinkButton href={b.action.href} variant="secondary">{t(b.action.label)}</LinkButton></p> : null}{emergencyStillOpen(blocks, categories) ? <p>{t("An emergency claim can still be made.")}</p> : null}</Alert>
              ))}
              {later.success ? <Alert kind="info" title={t("A claim for the later support you were given")}><p>{t("Ask for no more than the amount agreed. It is decided like any other claim.")}</p></Alert> : null}
              <ClaimWizard categories={categories} terms={terms} declaration={{ version: CURRENT_DECLARATION, paragraphs: declarationText(CURRENT_DECLARATION)! }} startCategoryId={start.success ? start.data : undefined} laterSupportId={start.success && later.success ? later.data : undefined} />
            </div>
          )}
    </AppShell>
  );
}
