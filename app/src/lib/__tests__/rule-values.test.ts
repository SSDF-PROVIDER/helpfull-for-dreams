import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ruleValueRows } from "../rule-values";
import { SETTING_KEYS, SETTINGS } from "../settings";

describe("the rule values for the sponsors to confirm (Phase 0, #13)", () => {
  const rows = ruleValueRows();
  it("lists every setting once, in plain words, with nothing missing", () => {
    expect(rows.map((r) => r.key)).toEqual([...SETTING_KEYS]);
    for (const r of rows) {
      expect(r.description.length).toBeGreaterThan(3);
      for (const text of [r.start, r.range]) expect(text).not.toMatch(/undefined|NaN|\[object/);
    }
  });
  it("says money in rupees with Indian grouping, percentages with %, and the unit once in a range", () => {
    const by = Object.fromEntries(rows.map((r) => [r.key, r]));
    expect(by.daily_payment_limit_paise).toMatchObject({ start: "₹1,00,000" });
    expect(by.two_approver_threshold_paise!.range).toBe("₹1,000 to ₹10,00,000");
    expect(by.post_check_sample_pct).toMatchObject({ start: "5%", range: "0% to 100%" });
    expect(by.approver_term_months).toMatchObject({ start: "12 months", range: "1 to 60 months" });
    expect(by.statement_upload_frequency).toMatchObject({ start: "weekly", range: "weekly or daily" });
  });
  it("says one of something in the singular, and a choice in plain words", () => {
    const by = Object.fromEntries(rows.map((r) => [r.key, r]));
    expect(by.unbilled_advances_per_student!.start).toBe("1 advance");
    expect(by.bank_details_extra_years_after_graduation!.start).toBe("1 year");
    expect(by.course_unfinished_per_student!.start).toBe("1 course");
    expect(by.bill_grace_days!.start).toBe("14 days");
    expect(by.advance_auto_approve_basis!.start).toBe("the category's Min");
    for (const r of rows) expect(`${r.start} ${r.range}`, r.key).not.toMatch(/\b1 (advances|years|courses|claims|months|days|payments|hours)\b/);
  });
  it("the starting value shown is the one the code ships with", () => {
    for (const r of rows) {
      const d = SETTINGS[r.key as keyof typeof SETTINGS];
      if (d.kind === "int" && d.unit !== "paise") expect(r.start).toContain(String(d.default));
    }
  });

  const docPath = path.join(import.meta.dirname, "..", "..", "..", "..", "plan-v0", "phase-0", "decisions-register.md");
  it.skipIf(!existsSync(docPath) && !process.env.CI)("the decisions register matches the code exactly (regenerate with: npm run rule-values -- --md)", () => {
    const doc = readFileSync(docPath, "utf8");
    // The first four columns come from the code; the last two ("Confirmed value", "Date") are filled in by people and are not compared.
    const inDoc = [...doc.matchAll(/^\| `(\w+)` \| (.+?) \| (.+?) \| (.+?) \|.*\|$/gm)].map((m) => ({ key: m[1], description: m[2], start: m[3], range: m[4] }));
    expect(inDoc).toEqual(rows.map(({ key, description, start, range }) => ({ key, description, start, range })));
  });
});
