import { describe, expect, it } from "vitest";
import { holderDiffers } from "../identity";

describe("is the bank account holder the student?", () => {
  it.each([["ABHINAYA K K", "Abhinaya K"], ["K. Abhinaya", "Abhinaya K"], ["SHARMA PRIYA", "Priya Sharma"], ["Mr Arunkumar S", "Arun Kumar S"], ["ABHINAVA K", "Abhinaya K"]])("%s is %s", (h, s) => expect(holderDiffers(h, s)).toBe(false));
  it.each([["Ravi Chandran", "Abhinaya K"], ["Priya", "Priya Sharma"], ["Arul S", "Arun S"], ["", "Priya Sharma"]])("%s is not %s", (h, s) => expect(holderDiffers(h, s)).toBe(true));
  it("a name of initials only is compared whole", () => { expect(holderDiffers("Bo K", "K Bo")).toBe(false); expect(holderDiffers("Al K", "K Bo")).toBe(true); });
});
