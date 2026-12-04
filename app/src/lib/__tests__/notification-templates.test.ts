import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SmtpEmail, RoutedDelivery, otpMessage } from "../delivery";
import type { Delivery, Message } from "../delivery";
import { SMS_CATEGORIES, TEMPLATES, TEMPLATE_KEYS, dltTemplateId, dltText, fill, placeholders, renderEmail, renderSms, requiredVars } from "../notification-templates";
import type { Template } from "../notification-templates";

describe("template store", () => {
  it.each(TEMPLATE_KEYS)("%s", (key) => {
    const tpl = TEMPLATES[key] as Template;
    // SMS only for OTPs, payments, blocks, Emergency and account security
    if (tpl.sms !== null) expect(SMS_CATEGORIES, `${key} has an SMS but is in category ${tpl.category}`).toContain(tpl.category);
    if (tpl.category === "info") expect(tpl.sms).toBeNull();
    // every channel can be rendered from the same variables, and the SMS stays short enough to register
    const vars = Object.fromEntries(requiredVars(key).map((v) => [v, "X1"]));
    expect(() => fill(tpl.inApp.title + tpl.inApp.body, vars)).not.toThrow();
    if (tpl.email) expect(renderEmail(key, vars).subject.length).toBeGreaterThan(3);
    if (tpl.sms) {
      expect(renderSms(key, vars).length).toBeLessThanOrEqual(320);
      expect(dltText(key)).not.toMatch(/\{(?!#var#\})/); // every placeholder became {#var#}
      expect(tpl.sms).not.toMatch(/https?:\/\/(?!\{)/); // no hard-coded links
    } else expect(dltText(key)).toBeNull();
  });
  it("one-time codes and security alerts exist for every case in the plan", () => {
    for (const k of ["otp.verification", "otp.contact_change", "payment.sent", "payment.returned", "bill.due_soon", "claims.blocked", "contact.changed", "emergency.claim_to_approvers", "emergency.ready_to_pay", "payments.state_changed"]) {
      expect(TEMPLATE_KEYS).toContain(k);
    }
  });
  it("only reminders respect quiet hours; codes, payments, blocks and security alerts do not wait", () => {
    for (const k of TEMPLATE_KEYS) {
      const tpl = TEMPLATES[k] as Template;
      if (["otp", "payment", "emergency", "security"].includes(tpl.category)) expect(tpl.quietHours, k).toBe(false);
    }
    expect((TEMPLATES["bill.reminder"] as Template).quietHours).toBe(true);
  });
  it("a missing value is an error, and control characters cannot be smuggled into a message", () => {
    expect(() => fill("Hello {name}", {})).toThrow(/Missing value "name"/);
    expect(fill("Ref {r}", { r: "ABC\r\nBcc: x@evil" })).toBe("Ref ABC  Bcc: x@evil");
    expect(placeholders("{a} and {b} and {a}")).toEqual(["a", "b"]);
  });
  it("the one-time code text is the registered one", () => {
    expect(otpMessage("123456")).toBe("123456 is your SSDF verification code. Do not share it.");
  });
  it("reads DLT template ids from the environment", () => {
    expect(dltTemplateId("otp.verification", { DLT_TEMPLATE_IDS: '{"otp.verification":"1107001"}' })).toBe("1107001");
    expect(dltTemplateId("payment.sent", { DLT_TEMPLATE_IDS: '{"otp.verification":"1107001"}' })).toBeNull();
    expect(dltTemplateId("payment.sent", {})).toBeNull();
    expect(dltTemplateId("payment.sent", { DLT_TEMPLATE_IDS: "not json" })).toBeNull();
  });
  const docPath = path.join(import.meta.dirname, "..", "..", "..", "..", "plan-v0", "phase-0", "sms-dlt-templates.md");
  it.skipIf(!existsSync(docPath))("the Phase 0 registration list matches the code exactly", () => {
    const doc = readFileSync(docPath, "utf8");
    const inDoc = [...doc.matchAll(/^\| \d+ \| `([\w.]+)` \| (\w+) \| `(.+)` \|$/gm)].map((m) => ({ key: m[1], category: m[2], text: m[3] }));
    const inCode = TEMPLATE_KEYS.filter((k) => dltText(k)).map((k) => ({ key: k, category: (TEMPLATES[k] as Template).category, text: dltText(k) }));
    expect(inDoc).toEqual(inCode);
  });
});

describe("delivery providers", () => {
  it("sends email through SMTP with a subject, and refuses SMS", async () => {
    const sent: Record<string, unknown>[] = [];
    const smtp = new SmtpEmail({ sendMail: async (o) => { sent.push(o); } }, "SSDF <no-reply@example.org>");
    await smtp.send({ channel: "email", to: "a@example.org", subject: "Hello", body: "Body" });
    expect(sent).toEqual([{ from: "SSDF <no-reply@example.org>", to: "a@example.org", subject: "Hello", text: "Body" }]);
    await expect(smtp.send({ channel: "sms", to: "9876543210", body: "x" })).rejects.toThrow(/SMS/);
  });
  it("routes each channel to its own provider", async () => {
    const log: string[] = [];
    const mk = (n: string): Delivery => ({ send: async (m: Message) => { log.push(`${n}:${m.channel}`); } });
    const d = new RoutedDelivery(mk("sms"), mk("email"));
    await d.send({ channel: "sms", to: "1", body: "x" });
    await d.send({ channel: "email", to: "2", body: "y" });
    expect(log).toEqual(["sms:sms", "email:email"]);
  });
});
