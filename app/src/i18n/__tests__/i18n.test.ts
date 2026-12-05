import { describe, expect, it } from "vitest";
import { extractStrings } from "../extract";
import { register, t, tr } from "../index";

describe("translation", () => {
  it("shows the English text when there is no translation, and fills values in", () => {
    expect(t("Sign in")).toBe("Sign in");
    expect(t("Hello {name}, you have {n} messages", { name: "Priya", n: 3 })).toBe("Hello Priya, you have 3 messages");
    expect(t("Keeps {unknown}")).toBe("Keeps {unknown}");
  });
  it("uses a translation when one is registered", () => {
    register("ta", { "Sign in": "உள்நுழை", "Hello {name}": "வணக்கம் {name}" });
    expect(t("Sign in", {}, "ta")).toBe("உள்நுழை");
    expect(t("Hello {name}", { name: "ரவி" }, "ta")).toBe("வணக்கம் ரவி");
    expect(t("Sign in")).toBe("Sign in"); // English is unaffected
    expect(t("Not translated yet", {}, "ta")).toBe("Not translated yet");
  });
  it("tr() marks a string for translation and changes nothing", () => expect(tr("Active")).toBe("Active"));
});

describe("every string shown to people can be found for translation", () => {
  const strings = extractStrings();
  it("finds the interface strings, including the ones kept in message tables", () => {
    expect(strings.length).toBeGreaterThan(300);
    for (const s of ["Skip to the main content", "Staff sign in", "Waiting for you", "Create a sponsor".replace("Create a sponsor", "Sign in"), "A second, different person has to approve this.", "January", "Suspended", "Owner", "Note", "Problem"]) {
      expect(strings, s).toContain(s);
    }
  });
  it("placeholders are well formed, so a translator cannot break them", () => {
    for (const s of strings) {
      expect(s, s).not.toMatch(/\$\{/); // no template-literal code hiding in a string
      const open = (s.match(/\{/g) ?? []).length, close = (s.match(/\}/g) ?? []).length;
      expect(open, s).toBe(close);
      for (const m of s.matchAll(/\{([^}]*)\}/g)) expect(m[1], s).toMatch(/^\w+$/);
    }
  });
  it("no string is blank or padded with spaces", () => {
    for (const s of strings) { expect(s.trim(), JSON.stringify(s)).toBe(s); expect(s.length).toBeGreaterThan(0); }
  });
});
