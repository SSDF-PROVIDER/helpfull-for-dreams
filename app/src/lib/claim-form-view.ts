import type { WizardCategory, WizardDraft } from "@/components/client/claim-wizard";
import { periodPhrase } from "@/components/category-fields";
import type { CategoryVersion } from "./categories";
import type { DraftView } from "./claim-form";
import { documentsFor } from "./documents";
import type { Db } from "./db-types";
import { formatRupees } from "./money";
import { lastDayBefore } from "./time";

/** A category as the claim form shows it. Server only: the page passes this plain data to the form. */
export const toWizardCategory = (c: CategoryVersion): WizardCategory => ({
  id: c.categoryId, name: c.name, group: c.group, description: c.description, period: periodPhrase(c.supportPeriod), maxText: formatRupees(c.maxPaise), claimTypes: c.claimTypes, emergency: c.emergency,
});

/** A saved draft as the claim form needs it to carry on where the student stopped. */
export async function toWizardDraft(db: Db, view: DraftView): Promise<WizardDraft> {
  const { claim, details, category } = view;
  const paiseText = (paise: number) => String(paise / 100);
  return {
    id: claim.id, categoryId: category.categoryId, claimType: claim.claimType,
    amount: claim.amountRequestedPaise === null ? "" : paiseText(claim.amountRequestedPaise),
    purpose: details.purpose, billNumber: details.billNumber, vendor: details.vendor, billDate: details.billDate ?? "",
    items: details.items.map((i) => ({ description: i.description, price: paiseText(i.amountPaise) })),
    documents: (await documentsFor(db, "claim", claim.id)).map((d) => ({ documentId: d.documentId, kind: d.kind, version: d.version, checking: d.scanStatus === "pending" })),
    expiresOn: claim.timerDueAt ? lastDayBefore(claim.timerDueAt) : "",
  };
}
