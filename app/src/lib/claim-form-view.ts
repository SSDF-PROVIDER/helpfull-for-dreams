import type { WizardCategory, WizardTerms, WizardDraft } from "@/components/client/claim-wizard";
import { periodPhrase } from "@/components/category-fields";
import { t } from "@/i18n";
import { allowanceForAll } from "./allowance";
import type { Allowance } from "./allowance";
import { listCategories, openState } from "./categories";
import type { CategoryVersion } from "./categories";
import { blockFacts, blocksFor } from "./claim-checks";
import type { BlockFacts } from "./claim-checks";
import type { DraftView } from "./claim-form";
import type { Db } from "./db-types";
import { documentsFor } from "./documents";
import { formatRupees } from "./money";
import { currentRuleSet } from "./settings";
import { lastDayBefore } from "./time";
import { isCourseCategory } from "./domain";
import { reviewCycleWords } from "./review-cycles";

/** A category as the claim form shows it to this student: what is left of it and which kinds of claim are blocked now. */
export function toWizardCategory(c: CategoryVersion, facts: BlockFacts, allowance: Allowance, now = new Date()): WizardCategory {
  const blocked: WizardCategory["blocked"] = {};
  const window = openState(c, now); // outside its dates a category takes no new claims (requirements v1.1, FR-03)
  for (const type of c.claimTypes) {
    const blocks = blocksFor(facts, { claimType: type, emergency: c.emergency });
    if (!window.open) blocked[type] = `${t("This category is not taking claims now.")} ${window.why}.`;
    else if (blocks.length > 0) blocked[type] = blocks.map((b) => b.message).join(" ");
  }
  return {
    id: c.categoryId, name: c.name, group: c.group, description: c.description, period: periodPhrase(c.supportPeriod), maxText: formatRupees(c.maxPaise),
    // A per-incident category shares nothing between claims, so there is no "left" to show.
    leftText: c.supportPeriod === "per_incident" ? "" : t("{left} left.", { left: formatRupees(allowance.leftPaise) }),
    leftPaise: allowance.leftPaise, perIncident: c.supportPeriod === "per_incident",
    claimTypes: c.claimTypes, emergency: c.emergency, course: isCourseCategory(c), quotationRequired: c.quotationRequired === true, reviewText: c.reviewCycle && c.reviewDay ? reviewCycleWords(c.reviewCycle, c.reviewDay) : "", blocked,
  };
}

/** Everything the claim form and the home page need about this student, read once. */
export async function loadWizardContext(db: Db, studentPersonId: string, now = new Date()) {
  const [categories, facts, rules] = await Promise.all([listCategories(db), blockFacts(db, studentPersonId, now), currentRuleSet(db)]);
  const allowance = await allowanceForAll(db, studentPersonId, categories, now);
  const terms: WizardTerms = { firstPartPct: rules.values.course_first_part_pct, proofDays: rules.values.course_proof_due_days, leadDays: rules.values.instalment_lead_days, emergencyProofDays: rules.values.emergency_proof_days };
  return { categories, wizardCategories: categories.map((c) => toWizardCategory(c, facts, allowance.get(c.categoryId)!, now)), allowance, facts, terms };
}

/** A saved draft as the claim form needs it to carry on where the student stopped. */
export async function toWizardDraft(db: Db, view: DraftView): Promise<WizardDraft> {
  const { claim, details, category } = view;
  const paiseText = (paise: number) => String(paise / 100);
  return {
    id: claim.id, categoryId: category.categoryId, claimType: claim.claimType,
    amount: claim.amountRequestedPaise === null ? "" : paiseText(claim.amountRequestedPaise),
    purpose: details.purpose, billNumber: details.billNumber, vendor: details.vendor, billDate: details.billDate ?? "", courseEndDate: details.courseEndDate ?? "", emergencyKind: details.emergencyKind ?? "",
    items: details.items.map((i) => ({ description: i.description, price: paiseText(i.amountPaise) })),
    totalCost: details.instalments.length > 0 || details.totalCostPaise === null ? "" : paiseText(details.totalCostPaise),
    otherFunding: details.otherFundingPaise === null ? "" : paiseText(details.otherFundingPaise), otherFundingNote: details.otherFundingNote,
    instalments: details.instalments.map((x) => ({ dueOn: x.dueOn, amount: paiseText(x.amountPaise) })),
    documents: (await documentsFor(db, "claim", claim.id)).map((d) => ({ documentId: d.documentId, kind: d.kind, version: d.version, checking: d.scanStatus === "pending" })),
    expiresOn: claim.timerDueAt ? lastDayBefore(claim.timerDueAt) : "",
  };
}

/**
 * Whether to tell a blocked student that an emergency claim can still be made: only when the fund has an emergency category,
 * and the block does not stop emergencies too (a student who may not claim at all cannot).
 */
export const emergencyStillOpen = (blocks: { code: string }[], categories: { emergency: boolean }[]): boolean =>
  blocks.length > 0 && blocks.every((b) => b.code !== "not_eligible") && categories.some((c) => c.emergency);
