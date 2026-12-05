import { HOUR_MS, MINUTE_MS } from "./time";

/** Authentication limits from plan sections 1 and 11. Moves to versioned settings with issue #26. */
export const AUTH = {
  sessionIdleMs: 30 * MINUTE_MS, // 30-minute session timeout
  sessionMaxMs: 12 * HOUR_MS, // absolute limit, however active
  stepUpMs: 10 * MINUTE_MS, // step-up stays valid for 10 minutes
  lockAfterFailures: 5, // failed attempts before the account locks
  lockMs: 15 * MINUTE_MS,
  ipFailureLimit: 20, // failed attempts per address in the window
  ipWindowMs: 15 * MINUTE_MS,
  inviteTtlMs: 72 * HOUR_MS,
  minPasswordLength: 12,
  cookieName: "ssdf_session",
} as const;
