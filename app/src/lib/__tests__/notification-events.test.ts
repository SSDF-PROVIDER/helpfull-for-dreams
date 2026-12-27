import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { NOTIFICATION_EVENTS } from "../notification-events";
import { TEMPLATES, TEMPLATE_KEYS } from "../notification-templates";
import type { Template } from "../notification-templates";

// Every source file except the templates themselves, this table and the tests: where a template must be sent from.
const SRC = path.join(import.meta.dirname, "..", "..");
function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = path.join(dir, f);
    if (statSync(p).isDirectory()) return f === "__tests__" ? [] : sources(p);
    return /\.(ts|tsx)$/.test(f) && !/notification-(templates|events)\.ts$/.test(f) ? [readFileSync(p, "utf8")] : [];
  });
}
const code = sources(SRC).join("\n");
const sent = (key: string) => code.includes(`"${key}"`);

describe("the notifications of plan section 10 (#79)", () => {
  it.each(NOTIFICATION_EVENTS.map((e) => [`${e.to}: ${e.event}`, e] as const))("%s", (_name, e) => {
    if (e.instead) {
      expect(e.templates).toEqual([]);
      return;
    }
    expect(e.templates.length).toBeGreaterThan(0);
    for (const key of e.templates) {
      expect(TEMPLATE_KEYS, key).toContain(key);
      expect(sent(key), `${key} is never sent`).toBe(true);
    }
    // Where the plan asks for SMS, one of its templates has SMS text (the template test keeps SMS to the allowed kinds).
    if (e.sms) expect(e.templates.some((key) => (TEMPLATES[key] as Template).sms !== null), `${e.event} needs SMS text`).toBe(true);
  });

  it("covers every recipient in the plan's table, and no template is defined without being sent", () => {
    expect(new Set(NOTIFICATION_EVENTS.map((e) => e.to))).toEqual(new Set(["student", "approver", "sponsor", "admin", "owner", "reviewer"])); // owners: well-being requests and incidents; reviewers: questions asked (requirements v1.1)
    expect(TEMPLATE_KEYS.filter((key) => !sent(key))).toEqual([]);
  });
});
