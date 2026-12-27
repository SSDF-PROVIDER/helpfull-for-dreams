import { t, tr } from "@/i18n";
import type { FieldDef } from "@/components/client/api-form";
import type { CategoryData } from "@/lib/categories";
import { SUPPORT_PERIODS } from "@/lib/domain";
import type { SupportPeriod } from "@/lib/domain";
import { REVIEW_CYCLES, REVIEW_DAYS, WEEKDAYS } from "@/lib/review-cycles";

const PERIOD_WORDS: Record<SupportPeriod, string> = {
  monthly: tr("Every month"), per_semester: tr("Every semester"), per_year: tr("Every year"), one_time: tr("One time only"), per_incident: tr("Each incident"),
};
const PERIOD_PHRASES: Record<SupportPeriod, string> = {
  monthly: tr("each month"), per_semester: tr("each semester"), per_year: tr("each year"), one_time: tr("in total, one time only"), per_incident: tr("for each incident"),
};
/** How often the Max renews, as part of a sentence for students: "Up to ₹3,000 each year". */
export const periodPhrase = (p: SupportPeriod): string => t(PERIOD_PHRASES[p]);
export const periodLabel = (p: SupportPeriod): string => t(PERIOD_WORDS[p]);

const CYCLE_WORDS: Record<(typeof REVIEW_CYCLES)[number], string> = { weekly: tr("Every week"), fortnightly: tr("Every other week"), monthly: tr("Every month") };

/** Rupees with paise: the same two decimals the server accepts (parseRupees). */
const AMOUNT_STEP = "0.01";
const rupeesText = (paise: number): string => String(paise / 100);

/** The form for adding or changing a category (amounts in rupees). `from` pre-fills it when changing one. */
export function categoryFields(from?: CategoryData): FieldDef[] {
  return [
    { name: "name", label: t("Name"), required: true, maxLength: 80, defaultValue: from?.name },
    { name: "group", label: t("Group"), hint: t("Categories in the same group are listed together, for example Education or Living."), required: true, maxLength: 60, defaultValue: from?.group },
    { name: "description", label: t("What it covers"), type: "textarea", maxLength: 300, defaultValue: from?.description, sendEmpty: true },
    { name: "supportPeriod", label: t("How often the Max renews"), type: "select", required: true, defaultValue: from?.supportPeriod ?? "per_year", options: SUPPORT_PERIODS.map((p) => ({ value: p, label: periodLabel(p) })) },
    { name: "min", label: t("Min (₹)"), hint: t("The smallest usual amount. An advance up to this is approved automatically."), type: "number", step: AMOUNT_STEP, required: true, inputMode: "decimal", defaultValue: from && rupeesText(from.minPaise) },
    { name: "typical", label: t("Typical (₹)"), hint: t("A normal claim. Reimbursements up to this can be approved automatically."), type: "number", step: AMOUNT_STEP, required: true, inputMode: "decimal", defaultValue: from && rupeesText(from.typicalPaise) },
    { name: "max", label: t("Max (₹)"), hint: t("The most a student can be paid in this category in one period, in total."), type: "number", step: AMOUNT_STEP, required: true, inputMode: "decimal", defaultValue: from && rupeesText(from.maxPaise) },
    { name: "allowAdvance", label: t("Students can ask for an advance"), hint: t("Paid first, with the bill due in 14 days. Reimbursement is always allowed."), type: "checkbox", defaultValue: from?.claimTypes.includes("advance") ? "on" : undefined },
    { name: "allowStaged", label: t("Paid in two parts (a course)"), hint: t("For courses: a sponsor approves, part is paid now and the rest after proof of completion."), type: "checkbox", defaultValue: from?.claimTypes.includes("staged") ? "on" : undefined },
    { name: "health", label: t("Health claim"), hint: t("Documents can be opened only by approvers cleared for health."), type: "checkbox", defaultValue: from?.health ? "on" : undefined },
    { name: "emergency", label: t("Emergency"), hint: t("Never approved automatically; proof can follow within 7 days."), type: "checkbox", defaultValue: from?.emergency ? "on" : undefined },
    { name: "openFrom", label: t("Takes claims from (optional)"), hint: t("Leave empty for no start date. Not for an Emergency category, which is always open."), type: "date", defaultValue: from?.openFrom ?? undefined, sendEmpty: true },
    { name: "openUntil", label: t("Takes claims until (optional)"), hint: t("The last day new claims can be sent. Claims already made carry on."), type: "date", defaultValue: from?.openUntil ?? undefined, sendEmpty: true },
    { name: "quotationRequired", label: t("A quotation is needed for an advance or a course"), hint: t("The student attaches the seller's or institute's quotation before sending a claim that is paid before the bill exists."), type: "checkbox", defaultValue: from?.quotationRequired ? "on" : undefined },
    { name: "reviewCycle", label: t("Review cycle (optional)"), hint: t("Claims wait and go to the approvers together on the review day. Leave empty to review each claim as it comes. Not for an Emergency category."), type: "select", defaultValue: from?.reviewCycle ?? "", sendEmpty: true,
      options: [{ value: "", label: t("None: each claim as it comes") }, ...REVIEW_CYCLES.map((c) => ({ value: c, label: t(CYCLE_WORDS[c]) }))] },
    { name: "reviewDay", label: t("Review day"), hint: t("Weekly or fortnightly: {from} = Monday to {to} = Sunday ({days}). Monthly: a day of the month, {mfrom} to {mto}.", { from: REVIEW_DAYS.weekly.min, to: REVIEW_DAYS.weekly.max, days: WEEKDAYS.map((d, i) => `${i + 1} ${t(d)}`).join(", "), mfrom: REVIEW_DAYS.monthly.min, mto: REVIEW_DAYS.monthly.max }), type: "number", step: "1", defaultValue: from?.reviewDay != null ? String(from.reviewDay) : undefined, sendEmpty: true },
    { name: "reason", label: t("Why?"), type: "textarea", required: true, maxLength: 500 },
  ];
}
