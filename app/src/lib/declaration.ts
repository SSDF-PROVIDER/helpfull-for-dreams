/**
 * The declaration a student accepts when they submit a claim (plan section 4). The wording is versioned: a claim stores
 * the version and the time, so what a student agreed to can always be shown later. Never edit a published version:
 * add a new one and make it the current one. (The sponsors approve the wording in the Fund Rules.)
 */
export const DECLARATIONS = {
  "2026-1": [
    "I declare that everything I have written in this claim, and every document I have attached, is true, and that the documents are my own or my family's and have not been changed.",
    "I understand that a false or repeated claim can lead to this and my other claims being refused, to money being returned, and to action by the college.",
    "I agree that the fund may check my documents and details with the college and the seller, and may keep my claim records for 8 years.",
  ],
} as const satisfies Record<string, readonly string[]>;

export type DeclarationVersion = keyof typeof DECLARATIONS;

/** The version a student must accept today. */
export const CURRENT_DECLARATION: DeclarationVersion = "2026-1";

/** The exact words of a version a claim stored, or null for a version that never existed. */
export const declarationText = (version: string): readonly string[] | null => (Object.hasOwn(DECLARATIONS, version) ? DECLARATIONS[version as DeclarationVersion] : null);
