import { z } from "zod";
import { t } from "@/i18n";
import { Alert, EmptyState, PageHeader } from "@/components/ui";
import { AppShell } from "@/components/shell";
import { ClaimWizard } from "@/components/client/claim-wizard";
import { listCategories } from "@/lib/categories";
import { CURRENT_DECLARATION, declarationText } from "@/lib/declaration";
import { getPool } from "@/lib/db";
import { toWizardCategory } from "@/lib/claim-form-view";
import { studentClaimState } from "@/lib/lifecycle";
import { requireStudent } from "@/lib/page-auth";

export const dynamic = "force-dynamic";
export const metadata = { title: "New claim" };

export default async function NewClaim({ searchParams }: { searchParams: Promise<{ category?: string }> }) {
  const p = await requireStudent();
  const db = getPool();
  const state = await studentClaimState(db, p.personId);
  const categories = (await listCategories(db)).map(toWizardCategory);
  const start = z.string().uuid().safeParse((await searchParams).category);
  return (
    <AppShell home="/student" nav={[{ href: "/student", label: t("Home") }]} roleLabel={t("Student")}>
      <PageHeader title={t("New claim")} subtitle={t("Take your time: your draft is saved, and nothing is sent until you accept the declaration at the end.")} />
      {!state.eligible
        ? <Alert kind="warning" title={t("You cannot start a new claim.")}><p>{state.reason}</p></Alert>
        : categories.length === 0
          ? <EmptyState title={t("Claims are not open yet.")}>{t("The fund has not added any categories. Please check again soon.")}</EmptyState>
          : <ClaimWizard categories={categories} declaration={{ version: CURRENT_DECLARATION, paragraphs: declarationText(CURRENT_DECLARATION)! }} startCategoryId={start.success ? start.data : undefined} />}
    </AppShell>
  );
}
