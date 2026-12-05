import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/** RFC 6238 time-based one-time passwords (SHA-1, 30 seconds, 6 digits), as used by authenticator apps. */
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export const STEP_MS = 30_000;

export function base32Encode(buf: Buffer): string {
  let bits = 0, value = 0, out = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) { out += ALPHABET[(value >>> (bits - 5)) & 31]; bits -= 5; }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(s: string): Buffer {
  let bits = 0, value = 0;
  const out: number[] = [];
  for (const ch of s.replace(/=+$/, "").toUpperCase()) {
    const i = ALPHABET.indexOf(ch);
    if (i < 0) throw new Error("invalid base32");
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 255); bits -= 8; }
  }
  return Buffer.from(out);
}

export const newTotpSecret = (): string => base32Encode(randomBytes(20));

export function totpAtStep(secret: string, step: number, digits = 6): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const h = createHmac("sha1", base32Decode(secret)).update(counter).digest();
  const o = h[h.length - 1]! & 15;
  const bin = ((h[o]! & 0x7f) << 24) | (h[o + 1]! << 16) | (h[o + 2]! << 8) | h[o + 3]!;
  return String(bin % 10 ** digits).padStart(digits, "0");
}

export type TotpResult = { ok: true; step: number } | { ok: false };

/**
 * Accepts the current code and one step either side (clock drift). A step at or
 * before `lastUsedStep` is refused, so a code cannot be used twice.
 */
export function verifyTotp(secret: string, code: string, nowMs: number, lastUsedStep: number | null, window = 1): TotpResult {
  if (!/^\d{6}$/.test(code)) return { ok: false };
  const current = Math.floor(nowMs / STEP_MS);
  for (let off = -window; off <= window; off++) {
    const step = current + off;
    if (lastUsedStep !== null && step <= lastUsedStep) continue;
    const want = Buffer.from(totpAtStep(secret, step));
    if (timingSafeEqual(want, Buffer.from(code))) return { ok: true, step };
  }
  return { ok: false };
}

export const otpauthUri = (secret: string, account: string, issuer = "SSDF"): string =>
  `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&digits=6&period=30`;
