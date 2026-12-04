import { randomBytes, scrypt as scryptCb, timingSafeEqual } from "node:crypto";
import { AUTH } from "./auth-config";

type Scrypt = (pw: string, salt: Buffer, keylen: number, opts: { N: number; r: number; p: number; maxmem: number }) => Promise<Buffer>;
const scrypt: Scrypt = (pw, salt, keylen, opts) =>
  new Promise((resolve, reject) => scryptCb(pw, salt, keylen, opts, (e, k) => (e ? reject(e) : resolve(k))));

const N = 2 ** 15, R = 8, P = 1;
const maxmem = 256 * N * R;

/** scrypt with a random salt. Stored as scrypt$N$r$p$salt$hash so parameters can change later. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const key = await scrypt(password.normalize("NFKC"), salt, 32, { N, r: R, p: P, maxmem });
  return `scrypt$${N}$${R}$${P}$${salt.toString("base64")}$${key.toString("base64")}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [alg, n, r, p, salt, hash] = stored.split("$");
  if (alg !== "scrypt" || !n || !r || !p || !salt || !hash) return false;
  const expected = Buffer.from(hash, "base64");
  const key = await scrypt(password.normalize("NFKC"), Buffer.from(salt, "base64"), expected.length, {
    N: Number(n), r: Number(r), p: Number(p), maxmem: 256 * Number(n) * Number(r),
  });
  return timingSafeEqual(key, expected);
}

let dummy: Promise<string> | undefined;
/** Used when the account does not exist, so a sign-in takes as long either way. */
export const dummyHash = (): Promise<string> => (dummy ??= hashPassword("not-a-real-password"));

const COMMON = new Set(["password1234", "123456789012", "qwertyuiop12", "administrator", "welcome12345", "changeme1234"]);

/** Returns the problems with a proposed password, empty when it is acceptable. */
export function passwordProblems(pw: string): string[] {
  const problems: string[] = [];
  if (pw.length < AUTH.minPasswordLength) problems.push(`must be at least ${AUTH.minPasswordLength} characters`);
  if (new Set(pw).size < 5) problems.push("is too repetitive");
  if (COMMON.has(pw.toLowerCase())) problems.push("is too common");
  return problems;
}
