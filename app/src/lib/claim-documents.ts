import type { ClaimType, DocumentKind } from "./domain";

/**
 * Which documents a claim takes, and which it needs before it can be sent. One list, read by the server's check
 * (claim-form.ts `missingForSubmit`), the claim form and the claim pages, so they never disagree. Pure: no database.
 *
 * - A reimbursement needs its bill; a course paid back in one payment needs the completion certificate as well.
 * - An advance or a course paid in parts is paid before the bill exists: it takes a quotation (FR-04), needed when its
 *   category says so.
 * - An Emergency is sent first and proved afterwards: nothing is needed to send it.
 */
export const CLAIM_FORM_DOCUMENT_KINDS = ["bill", "claim_proof", "completion_proof", "quotation"] as const;
export type ClaimFormDocumentKind = (typeof CLAIM_FORM_DOCUMENT_KINDS)[number];

/** How each kind of document is named on the screens. */
export const DOCUMENT_WORDS: Record<DocumentKind, string> = {
  bill: "Bill", claim_proof: "Proof", completion_proof: "Completion certificate", bank_proof: "Bank document", payment_proof: "Payment screenshot", quotation: "Quotation",
};

export interface DocumentSlot { kind: ClaimFormDocumentKind; required: boolean }
export interface SlotCategory { emergency: boolean; course: boolean; quotationRequired?: boolean }

/** The documents the claim form asks for, in order. */
export function documentSlots(category: SlotCategory, claimType: ClaimType): DocumentSlot[] {
  if (claimType !== "reimbursement") return [{ kind: "quotation", required: !category.emergency && category.quotationRequired === true }];
  const out: DocumentSlot[] = [{ kind: "bill", required: !category.emergency }];
  if (category.course) out.push({ kind: "completion_proof", required: true });
  return out;
}

/** The documents still missing before the claim can be sent. */
export const missingDocuments = (category: SlotCategory, claimType: ClaimType, attached: Iterable<string>): ClaimFormDocumentKind[] => {
  const have = new Set(attached);
  return documentSlots(category, claimType).filter((s) => s.required && !have.has(s.kind)).map((s) => s.kind);
};
