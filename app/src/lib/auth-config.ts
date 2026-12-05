/** Authentication limits from plan sections 1 and 11. Moves to versioned settings with issue #26. */
export const AUTH = {
  sessionIdleMs: 30 * 60_000, // 30-minute session timeout
  sessionMaxMs: 12 * 3_600_000, // absolute limit, however active
  stepUpMs: 10 * 60_000, // step-up stays valid for 10 minutes
  lockAfterFailures: 5, // failed attempts before the account locks
  lockMs: 15 * 60_000,
  ipFailureLimit: 20, // failed attempts per address in the window
  ipWindowMs: 15 * 60_000,
  inviteTtlMs: 72 * 3_600_000,
  minPasswordLength: 12,
  cookieName: "ssdf_session",
} as const;
