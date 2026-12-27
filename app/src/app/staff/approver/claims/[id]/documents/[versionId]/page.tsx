import { notFound } from "next/navigation";
import { t } from "@/i18n";
import { Alert, LinkButton, PageHeader } from "@/components/ui";
import { AppShell, roleLabel, staffNav } from "@/components/shell";
import { isClaimId } from "@/lib/claims";
import { requireStaff } from "@/lib/page-auth";

export const dynamic = "force-dynamic";
export const metadata = { title: "Document" };

// The watermarked viewer: the document is shown in the page, with the PDF toolbar hidden and no download link.
export default async function DocumentViewer({ params }: { params: Promise<{ id: string; versionId: string }> }) {
  const p = await requireStaff({ roles: ["approver", "sponsor", "reviewer"] });
  const { id, versionId } = await params;
  if (!isClaimId(id) || !isClaimId(versionId)) notFound();
  return (
    <AppShell home="/staff" nav={staffNav(p.roles)} roleLabel={roleLabel(p.roles)}>
      <PageHeader title={t("Document")} subtitle={t("Your name and the time are on every page. Opening it is recorded. Do not copy or share it.")} />
      <Alert kind="info" title={t("Confidential")}><p>{t("This document is shown for your review only. Downloading is turned off.")}</p></Alert>
      <iframe
        title={t("Document")}
        src={`/api/approver/claims/${id}/documents/${versionId}#toolbar=0&navpanes=0`}
        style={{ width: "100%", height: "80vh", border: "1px solid var(--border, #ccc)", marginTop: "1rem" }}
      />
      <div style={{ marginTop: "1rem" }}><LinkButton href={`/staff/approver/claims/${id}`} variant="secondary">{t("Back to the claim")}</LinkButton></div>
    </AppShell>
  );
}
