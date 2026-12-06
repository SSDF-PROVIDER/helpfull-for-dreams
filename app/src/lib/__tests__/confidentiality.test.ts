import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { CONFIDENTIALITY_AGREEMENTS, CURRENT_CONFIDENTIALITY, confidentialityText } from "../confidentiality";

describe("the approver confidentiality agreement", () => {
  it("the version an approver must accept exists and has words", () => {
    const words = confidentialityText(CURRENT_CONFIDENTIALITY);
    expect(words).not.toBeNull();
    expect(words!.length).toBeGreaterThan(0);
    for (const paragraph of words!) expect(paragraph.trim().length).toBeGreaterThan(20);
  });
  it("every published version has words, and a version that never existed has none", () => {
    for (const [version, paragraphs] of Object.entries(CONFIDENTIALITY_AGREEMENTS)) expect(confidentialityText(version), version).toEqual(paragraphs);
    expect(confidentialityText("1999-9")).toBeNull();
    expect(confidentialityText("constructor")).toBeNull();
  });
  it("covers what the approver code of conduct asks: confidentiality, conflicts, evidence, no outside contact, that views are recorded", () => {
    const all = confidentialityText(CURRENT_CONFIDENTIALITY)!.join(" ").toLowerCase();
    for (const topic of ["confidential", "conflict|reason i could not be fair", "evidence", "outside the app", "recorded"]) expect(all, topic).toMatch(new RegExp(topic));
  });
  /** What approvers accepted must never be edited: add "2026-2" with the new wording and make it current. */
  it("a published version's words are pinned (never edited after the fact)", () => {
    const fingerprint = (v: keyof typeof CONFIDENTIALITY_AGREEMENTS) => createHash("sha256").update(CONFIDENTIALITY_AGREEMENTS[v].join("\n")).digest("hex");
    expect(fingerprint("2026-1")).toBe("621be5f7d3940cc068c3e99fe26fe144ade7b432f0edda9ab30c0c785875b64b");
  });
});
