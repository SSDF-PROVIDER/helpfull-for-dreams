/**
 * Database advisory locks: each serialises one kind of change across the whole app. Every number is defined here, so
 * two can never be the same by accident (a test checks they are all different).
 */
export const ADVISORY_LOCKS = {
  /** The audit log chain: one row is appended at a time so each hash can follow the one before. */
  auditChain: 72_024_001,
  /** Rule-set versions: one new version at a time, numbered in order. */
  ruleSets: 72_024_002,
  /** Category changes: one at a time, so names stay unique and versions stay in order. */
  categories: 72_024_003,
  /** One student's claim submissions: two tabs or phones at once take this in turn, so the limits are checked on the true state. (Paired with a per-student number.) */
  studentClaims: 72_024_004,
  /** One file or one bill at a time: two claims with the same file or the same bill details, submitted at once, take turns so the second one sees the first. (Paired with a number made from the file hash or bill key.) */
  fraudKeys: 72_024_010,
  /** Reservations and the waiting-for-funds queue: one decision at a time, so the queue order holds. */
  fundsQueue: 72_024_005,
  /** Starting and recording payments: one at a time, so two sponsors cannot both pass the daily limit. */
  payments: 72_024_006,
  /** Statement imports, matching and corrections: one at a time, so a line is matched once and reconciled in order. */
  statements: 72_024_007,
  /** One rate limit for one address or person at a time, so a burst cannot all read the same count. (Paired with a number made from the limit's key.) */
  rateLimits: 72_024_011,
} as const;
