/** The size limits of the claim form. In their own file so that files the form itself uses can read them without a circular import. */
export const CLAIM_FORM = { maxItems: 30, itemDescription: 100, purpose: 500, billNumber: 40, vendor: 100, maxDocuments: 10, otherFundingNote: 200 } as const;
