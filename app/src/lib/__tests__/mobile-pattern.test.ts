import { describe, expect, it } from "vitest";
import { MOBILE_PATTERN, normalizeMobile } from "../identity";

// The form's pattern (checked by the browser, which anchors it and uses the `v` flag) must agree with the server's rule.
const browser = new RegExp(`^(?:${MOBILE_PATTERN})$`, "v");

describe("mobile number rule in the form", () => {
  const cases = ["9876543210", "+91 98765 43210", "+919876543210", "919876543210", "09876543210", "98765-43210", "6000000000",
    "12335", "5876543210", "98765", "987654321012", "98765abcde", "", "+92 9876543210", "1234567890"];
  it.each(cases)("%s: browser and server agree", (v) => {
    expect(browser.test(v)).toBe(normalizeMobile(v) !== null);
  });
  it("refuses 12335", () => expect(browser.test("12335")).toBe(false));
});
