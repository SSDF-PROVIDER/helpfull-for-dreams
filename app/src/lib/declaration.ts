/**
 * The declaration a student accepts when they submit a claim (plan section 4). The wording is versioned: a claim stores
 * the version and the time, so what a student agreed to can always be shown later. Never edit a published version:
 * add a new one and make it the current one. (The sponsors approve the wording in the Fund Rules.)
 */
import { versionedText } from "./versioned-text";

const DECLARATION = versionedText({
  "2026-1": [
    "I declare that everything I have written in this claim, and every document I have attached, is true, and that the documents are my own or my family's and have not been changed.",
    "I understand that a false or repeated claim can lead to this and my other claims being refused, to money being returned, and to action by the college.",
    "I agree that the fund may check my documents and details with the college and the seller, and may keep my claim records for 8 years.",
  ],
  // Requirements v1.1 (FR-18 and section 12): a claim is not an entitlement, and only a written approval is a promise.
  "2026-2": [
    "I declare that everything I have written in this claim, and every document I have attached, is true, and that the documents are my own or my family's and have not been changed.",
    "I understand that sending this claim does not guarantee any money. The fund is voluntary and privately funded, and it decides on my needs, its other commitments and the money it has. Only the fund's approval, for the amount and conditions it states, is a promise to pay.",
    "I understand that a false or repeated claim can lead to this and my other claims being refused, to money being returned, and to action by the college.",
    "I agree that the fund may check my documents and details with the college and the seller, and may keep my claim records for 8 years.",
  ],
}, "2026-2");

export const DECLARATIONS = DECLARATION.versions;
export type DeclarationVersion = keyof typeof DECLARATIONS;

/** The version a student must accept today. */
export const CURRENT_DECLARATION: DeclarationVersion = DECLARATION.current;

/** The exact words of a version a claim stored, or null for a version that never existed. */
export const declarationText = DECLARATION.text;
