import { createHmac, randomInt, timingSafeEqual } from "node:crypto";
import type { Db } from "./db-types";
import type { Scanner } from "./virus-scan";
import type { OtpPurpose } from "./domain";
import { MINUTE_MS } from "./time";
import type { Keys } from "./crypto";
import { DeliveryNotConfigured, smsInUse } from "./delivery";
import { DomainError } from "./domain-error";
import { auditCtx } from "./request-context";
import type { RequestCtx } from "./request-context";
import type { Delivery } from "./delivery";
import { renderEmail, renderSms } from "./notification-templates";
import type { TemplateKey } from "./notification-templates";

/** One-time codes for student sign-up, password reset and contact changes. */
export const OTP = { ttlMs: 10 * MINUTE_MS, maxAttempts: 5 } as const;
export type { OtpPurpose };

export class StudentAuthError extends DomainError {
  declare code: "invalid_input" | "delivery_failed" | "rate_limited";
  constructor(code: StudentAuthError["code"], message: string, public details: string[] = []) {
    super(code, message, ({ invalid_input: 400, delivery_failed: 503, rate_limited: 429 } as const)[code], { details });
  }
}
export type Ctx = RequestCtx;
export interface Deps { delivery: Delivery; baseUrl?: string; scanner?: Scanner }
export { auditCtx };

const otpHash = (keys: Keys, purpose: string, personId: string, code: string) =>
  createHmac("sha256", keys.index).update(`otp:${purpose}:${personId}:${code}`).digest("hex");
const sameHash = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Issues a code and sends it by email (and by SMS where SMS is in use, which is not production: decisions register 8c). */
export async function issueOtp(
  db: Db, deps: Deps, keys: Keys, personId: string, purpose: OtpPurpose, mobile: string | null, email: string | null, now: Date,
): Promise<{ sent: ("sms" | "email")[] }> {
  const template: TemplateKey = purpose === "contact" || purpose === "bank" ? "otp.contact_change" : "otp.verification";
  const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
  await db.query("UPDATE otp_codes SET used_at = $3 WHERE person_id = $1 AND purpose = $2 AND used_at IS NULL", [personId, purpose, now]); // older codes stop working
  await db.query(
    "INSERT INTO otp_codes (purpose, person_id, code_hash, expires_at, created_at) VALUES ($1,$2,$3,$4,$5)",
    [purpose, personId, otpHash(keys, purpose, personId, code), new Date(now.getTime() + OTP.ttlMs), now],
  );
  const sent: ("sms" | "email")[] = [];
  // Each channel is tried; a failed one is skipped so the other can still deliver the code.
  if (mobile && smsInUse()) {
    try { await deps.delivery.send({ channel: "sms", to: mobile, body: renderSms(template, { code }) }); sent.push("sms"); }
    catch { /* falls back to email below */ }
  }
  if (email) {
    try { const m = renderEmail(template, { code }); await deps.delivery.send({ channel: "email", to: email, subject: m.subject, body: m.body }); sent.push("email"); }
    catch { /* reported below if nothing was sent */ }
  }
  if (sent.length === 0) throw new StudentAuthError("delivery_failed", "The code could not be sent. Try again later.");
  return { sent };
}

export async function checkOtp(db: Db, keys: Keys, personId: string, purpose: OtpPurpose, code: string, now: Date): Promise<boolean> {
  const { rows } = await db.query<{ id: string; code_hash: string; attempts: number }>(
    "SELECT id, code_hash, attempts FROM otp_codes WHERE person_id = $1 AND purpose = $2 AND used_at IS NULL AND expires_at > $3 ORDER BY created_at DESC LIMIT 1 FOR UPDATE",
    [personId, purpose, now],
  );
  const o = rows[0];
  if (!o || o.attempts >= OTP.maxAttempts) return false;
  if (!/^\d{6}$/.test(code) || !sameHash(o.code_hash, otpHash(keys, purpose, personId, code))) {
    await db.query("UPDATE otp_codes SET attempts = attempts + 1 WHERE id = $1", [o.id]);
    return false;
  }
  await db.query("UPDATE otp_codes SET used_at = $2 WHERE id = $1", [o.id, now]);
  return true;
}

/** Sends a templated notice by SMS and email right away; a failed notice never blocks the caller. */
export async function notify(deps: Deps, to: { mobile?: string | null; email?: string | null }, template: TemplateKey, vars: Record<string, string | number> = {}): Promise<void> {
  if (to.mobile && smsInUse()) {
    try { await deps.delivery.send({ channel: "sms", to: to.mobile, body: renderSms(template, vars) }); }
    catch (e) { if (!(e instanceof DeliveryNotConfigured)) { /* a failed notice is not fatal */ } }
  }
  if (to.email) {
    try { const m = renderEmail(template, vars); await deps.delivery.send({ channel: "email", to: to.email, subject: m.subject, body: m.body }); }
    catch (e) { if (!(e instanceof DeliveryNotConfigured)) { /* a failed notice is not fatal */ } }
  }
}
