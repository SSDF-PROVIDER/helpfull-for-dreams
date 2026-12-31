import { HOUR_MS, MINUTE_MS } from "./time";

/**
 * Rate limits (sliding windows, see rate-limit.ts). Each is `limit` tries in `windowMs`. Abuse protection, not business
 * rules, so they live in code and not in the settings catalogue.
 */
export interface RateLimit { limit: number; windowMs: number }
export const RATE = {
  signupStartPerIp: { limit: 30, windowMs: HOUR_MS },
  otpPerPerson: { limit: 5, windowMs: HOUR_MS },
  resetStartPerIp: { limit: 30, windowMs: HOUR_MS },
  /** A whole college can share one address, and a code is easily mistyped. */
  resetPerIp: { limit: 60, windowMs: HOUR_MS },
  studentLoginPerIp: { limit: 30, windowMs: 15 * MINUTE_MS },
  // A whole college can share one address, and a blurred photo takes a few tries.
  cardCheckPerIp: { limit: 60, windowMs: HOUR_MS },
  fallbackStartPerIp: { limit: 40, windowMs: HOUR_MS },
  recoveryPerIp: { limit: 10, windowMs: HOUR_MS },
  /** Both steps of setting up an invited staff account. */
  inviteSetupPerIp: { limit: 30, windowMs: HOUR_MS },
} as const satisfies Record<string, RateLimit>;
