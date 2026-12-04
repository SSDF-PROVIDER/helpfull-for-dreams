import type { Db } from "./db-types";
import { getPool } from "./db";
import { parseEnv } from "./env";

/**
 * Sends one-time codes and notices. Development and staging use the fake provider,
 * which records messages in fake_outbox. The real SMS (TRAI DLT) and email providers
 * arrive with the Notification framework (issue #28); until then production refuses to send.
 */
export interface Message { channel: "sms" | "email"; to: string; body: string }
export interface Delivery { send(m: Message): Promise<void> }

export class DeliveryNotConfigured extends Error {
  constructor() { super("No real SMS/email provider is configured yet"); this.name = "DeliveryNotConfigured"; }
}

export class FakeDelivery implements Delivery {
  constructor(private db: Db) {}
  async send(m: Message) {
    await this.db.query("INSERT INTO fake_outbox (channel, recipient, body) VALUES ($1, $2, $3)", [m.channel, m.to, m.body]);
  }
}

export class RealDelivery implements Delivery {
  async send(): Promise<void> { throw new DeliveryNotConfigured(); }
}

export function getDelivery(): Delivery {
  return parseEnv().SMS_PROVIDER === "fake" ? new FakeDelivery(getPool()) : new RealDelivery();
}

export const otpMessage = (code: string): string => `${code} is your SSDF verification code. Do not share it.`;
