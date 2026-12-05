/**
 * Fixed vocabularies used by both the code and the database. The database repeats them in CHECK constraints,
 * so db.test checks (see domain-matches-schema.db.test.ts) fail if the two ever differ.
 */
/** Every student status the database accepts (the three below plus the two an admin sets by hand, minus overlap). */
export const STUDENT_STATUSES = ["active", "suspended", "graduated", "expired", "dropped_out"] as const;

/** Statuses that follow the dates (the lifecycle manages these three). */
export const LIFECYCLE_STATUSES = ["active", "graduated", "expired"] as const;
/** Statuses an admin can set by hand. */
export const ADMIN_STATUSES = ["active", "suspended", "dropped_out"] as const;
export type AdminStatus = (typeof ADMIN_STATUSES)[number];

export const PROOF_TYPES = ["id_card", "marksheet", "fee_receipt", "bonafide"] as const;
export type ProofType = (typeof PROOF_TYPES)[number];

export type OtpPurpose = "signup" | "reset" | "contact";
