import { createTransport } from "nodemailer";
import type { Db } from "./db-types";
import { getPool } from "./db";
import { parseEnv } from "./env";
import { renderSms } from "./notification-templates";

/**
 * Sends messages. Development and staging use the fake provider (messages are recorded in fake_outbox).
 * Email is real when SMTP_URL is set. SMS is not used in production (decisions register 8c: in the app and by email only).
 */
export interface Message { channel: "sms" | "email"; to: string; body: string; subject?: string; dltTemplateId?: string | null }
export interface Delivery { send(m: Message): Promise<void> }

export class DeliveryNotConfigured extends Error {
  constructor(what = "SMS/email") { super(`No real ${what} provider is configured yet`); this.name = "DeliveryNotConfigured"; }
}

export class FakeDelivery implements Delivery {
  constructor(private db: Db) {}
  async send(m: Message) {
    await this.db.query("INSERT INTO fake_outbox (channel, recipient, body) VALUES ($1, $2, $3)", [m.channel, m.to, m.subject ? `${m.subject}\n${m.body}` : m.body]);
  }
}

/** Real email over any SMTP server (set SMTP_URL, for example smtps://user:pass@smtp.example.com). */
export class SmtpEmail implements Delivery {
  constructor(private transport: { sendMail(o: Record<string, unknown>): Promise<unknown> }, private from: string) {}
  async send(m: Message) {
    if (m.channel !== "email") throw new DeliveryNotConfigured("SMS");
    await this.transport.sendMail({ from: this.from, to: m.to, subject: m.subject ?? "SSDF", text: m.body });
  }
}
export const smtpFromUrl = (url: string, from: string) => new SmtpEmail(createTransport(url), from);

/** Routes each message to the right provider for its channel. */
export class RoutedDelivery implements Delivery {
  constructor(private sms: Delivery, private email: Delivery) {}
  send(m: Message) { return (m.channel === "sms" ? this.sms : this.email).send(m); }
}

export class RealDelivery implements Delivery {
  async send(): Promise<void> { throw new DeliveryNotConfigured(); }
}

/**
 * Whether SMS is sent at all. Decisions register 8c: messages and codes reach people in the app and by email only, so with
 * the real provider (production) no SMS is queued or tried. The fake provider (development, staging, tests) still records the
 * SMS texts in fake_outbox, so they stay tested in case the decision is ever reopened.
 */
export const smsInUse = (env: Record<string, string | undefined> = process.env): boolean => env.SMS_PROVIDER === "fake";

export function getDelivery(): Delivery {
  const env = parseEnv();
  if (env.SMS_PROVIDER === "fake") return new FakeDelivery(getPool());
  return new RoutedDelivery(new RealDelivery(), env.SMTP_URL ? smtpFromUrl(env.SMTP_URL, env.EMAIL_FROM ?? "SSDF <no-reply@ssdf.local>") : new RealDelivery());
}

/** The one-time-code text, exactly as registered for SMS. */
export const otpMessage = (code: string): string => renderSms("otp.verification", { code });
