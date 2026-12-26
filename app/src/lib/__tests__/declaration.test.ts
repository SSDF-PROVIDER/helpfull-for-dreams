import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { CURRENT_DECLARATION, DECLARATIONS, declarationText } from "../declaration";

describe("the declaration", () => {
  it("the version a student must accept exists and has words", () => {
    const words = declarationText(CURRENT_DECLARATION);
    expect(words).not.toBeNull();
    expect(words!.length).toBeGreaterThan(0);
    for (const paragraph of words!) expect(paragraph.trim().length).toBeGreaterThan(20);
  });
  it("every published version has words, and a version that never existed has none", () => {
    for (const [version, paragraphs] of Object.entries(DECLARATIONS)) expect(declarationText(version), version).toEqual(paragraphs);
    expect(declarationText("1999-9")).toBeNull();
    expect(declarationText("constructor")).toBeNull(); // not a way into the object's own properties
    expect(declarationText("")).toBeNull();
  });
  /**
   * A published version is what students agreed to, so its words must never be edited: add a new version instead and make it
   * current. If this test fails because you changed the wording of "2026-1", add the next version with the new wording and keep the old ones.
   */
  it("a published version's words are pinned (never edited after the fact)", () => {
    const fingerprint = (v: keyof typeof DECLARATIONS) => createHash("sha256").update(DECLARATIONS[v].join("\n")).digest("hex");
    expect(fingerprint("2026-1")).toBe("2db1b0bce9d78eea6059fe6404fa68fbf22996ff61ab940325fd56c31c4687dc");
    expect(fingerprint("2026-2")).toBe("5df3a0087b59ec9d3fac3ef64bc7664fa976dced7c93b6b96f78cf771d318d8e");
  });
});
