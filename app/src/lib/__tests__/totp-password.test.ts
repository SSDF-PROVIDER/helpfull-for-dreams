import { describe, expect, it } from "vitest";
import { base32Decode, base32Encode, totpAtStep, verifyTotp } from "../totp";
import { hashPassword, passwordProblems, verifyPassword } from "../password";

// RFC 6238 appendix B uses the ASCII secret "12345678901234567890" with SHA-1.
const RFC_SECRET = base32Encode(Buffer.from("12345678901234567890"));

describe("TOTP (RFC 6238)", () => {
  it("matches the RFC test vectors (last 6 digits of the 8-digit codes)", () => {
    expect(totpAtStep(RFC_SECRET, Math.floor(59 / 30))).toBe("287082");
    expect(totpAtStep(RFC_SECRET, Math.floor(1111111109 / 30))).toBe("081804");
    expect(totpAtStep(RFC_SECRET, Math.floor(1234567890 / 30))).toBe("005924");
  });
  it("round-trips base32", () => {
    const b = Buffer.from("hello world, authenticator");
    expect(base32Decode(base32Encode(b)).equals(b)).toBe(true);
  });
  it("accepts the current code and one step either side, nothing further", () => {
    const now = 1_700_000_000_000, step = Math.floor(now / 30_000);
    for (const off of [-1, 0, 1]) expect(verifyTotp(RFC_SECRET, totpAtStep(RFC_SECRET, step + off), now, null).ok).toBe(true);
    expect(verifyTotp(RFC_SECRET, totpAtStep(RFC_SECRET, step + 2), now, null).ok).toBe(false);
    expect(verifyTotp(RFC_SECRET, totpAtStep(RFC_SECRET, step - 2), now, null).ok).toBe(false);
  });
  it("refuses a code that was already used", () => {
    const now = 1_700_000_000_000, step = Math.floor(now / 30_000);
    const code = totpAtStep(RFC_SECRET, step);
    expect(verifyTotp(RFC_SECRET, code, now, step).ok).toBe(false);
    expect(verifyTotp(RFC_SECRET, code, now, step - 1).ok).toBe(true);
  });
  it("rejects malformed codes", () => {
    for (const bad of ["", "12345", "1234567", "abcdef", "12 345"]) expect(verifyTotp(RFC_SECRET, bad, 0, null).ok).toBe(false);
  });
});

describe("passwords", () => {
  it("hashes with a random salt and verifies", async () => {
    const h = await hashPassword("a long passphrase here");
    expect(h).not.toContain("a long passphrase");
    expect(h.startsWith("scrypt$")).toBe(true);
    expect(await verifyPassword("a long passphrase here", h)).toBe(true);
    expect(await verifyPassword("a long passphrase herf", h)).toBe(false);
    expect(await hashPassword("a long passphrase here")).not.toBe(h);
  });
  it("rejects malformed stored hashes", async () => {
    expect(await verifyPassword("x", "garbage")).toBe(false);
  });
  it("enforces the policy", () => {
    expect(passwordProblems("short")).toEqual(["must be at least 12 characters"]);
    expect(passwordProblems("ab")).toHaveLength(2);
    expect(passwordProblems("aaaaaaaaaaaaaaaa").join()).toContain("repetitive");
    expect(passwordProblems("Password1234")).toContain("is too common");
    expect(passwordProblems("correct horse battery staple")).toEqual([]);
  });
});
