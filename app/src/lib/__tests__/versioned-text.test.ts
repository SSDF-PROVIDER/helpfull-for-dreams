import { describe, expect, it } from "vitest";
import { versionedText } from "../versioned-text";

describe("versioned wording", () => {
  const v = versionedText({ "1": ["old words"], "2": ["new words", "more"] }, "2");
  it("gives the exact words of a published version and the one in force", () => {
    expect(v.text("1")).toEqual(["old words"]);
    expect(v.text(v.current)).toEqual(["new words", "more"]);
    expect(v.current).toBe("2");
  });
  it("a version that never existed has no words, and the object's own properties are not a way in", () => {
    for (const bad of ["3", "", "constructor", "__proto__", "toString", "hasOwnProperty"]) expect(v.text(bad), bad).toBeNull();
  });
});
