import { describe, expect, it } from "vitest";
import { blindIndex, decryptValue, encryptValue, newDataKey, unwrapKey, wrapKey } from "../crypto";

describe("field encryption", () => {
  const dek = newDataKey();
  const p1 = "11111111-1111-1111-1111-111111111111";
  const p2 = "22222222-2222-2222-2222-222222222222";

  it("round-trips and never stores the plaintext", () => {
    const c = encryptValue(dek, p1, "mobile", "9876543210");
    expect(c).not.toContain("9876543210");
    expect(decryptValue(dek, p1, "mobile", c)).toBe("9876543210");
  });
  it("uses a fresh nonce each time", () => {
    expect(encryptValue(dek, p1, "name", "Ravi")).not.toBe(encryptValue(dek, p1, "name", "Ravi"));
  });
  it("is bound to the person and the field", () => {
    const c = encryptValue(dek, p1, "name", "Ravi");
    expect(() => decryptValue(dek, p2, "name", c)).toThrow();
    expect(() => decryptValue(dek, p1, "email", c)).toThrow();
  });
  it("detects tampering", () => {
    const c = encryptValue(dek, p1, "name", "Ravi");
    const flipped = c.slice(0, -4) + (c.endsWith("AAAA") ? "BBBB" : "AAAA");
    expect(() => decryptValue(dek, p1, "name", flipped)).toThrow();
  });
  it("wraps data keys with the master key, per person", () => {
    const master = Buffer.alloc(32, 5);
    const wrapped = wrapKey(master, dek, p1);
    expect(unwrapKey(master, wrapped, p1).equals(dek)).toBe(true);
    expect(() => unwrapKey(master, wrapped, p2)).toThrow();
    expect(() => unwrapKey(Buffer.alloc(32, 6), wrapped, p1)).toThrow();
  });
  it("blind index ignores case and spaces but depends on the field and key", () => {
    const k = Buffer.alloc(32, 2);
    expect(blindIndex(k, "student_id", "21CS 045").equals(blindIndex(k, "student_id", "21cs045"))).toBe(true);
    expect(blindIndex(k, "student_id", "21cs045").equals(blindIndex(k, "mobile", "21cs045"))).toBe(false);
    expect(blindIndex(k, "student_id", "x").equals(blindIndex(Buffer.alloc(32, 3), "student_id", "x"))).toBe(false);
  });
});
