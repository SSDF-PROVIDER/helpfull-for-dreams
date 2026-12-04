import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import { parseEnv } from "./env";

/**
 * Field encryption (plan section 11). Every person has their own data key (DEK).
 * The DEK is stored wrapped with the master key. Values are AES-256-GCM with the
 * person id and field name bound in as associated data, so a ciphertext cannot be
 * moved to another person or field.
 */
export interface Keys {
  master: Buffer;
  index: Buffer;
}

let cached: Keys | undefined;
export function getKeys(): Keys {
  if (!cached) {
    const env = parseEnv();
    cached = { master: Buffer.from(env.MASTER_KEY, "base64"), index: Buffer.from(env.INDEX_KEY, "base64") };
  }
  return cached;
}

const VERSION = "v1";

function seal(key: Buffer, aad: string, plaintext: Buffer): Buffer {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key, iv);
  c.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([c.update(plaintext), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), ct]);
}

function open(key: Buffer, aad: string, sealed: Buffer): Buffer {
  const iv = sealed.subarray(0, 12);
  const tag = sealed.subarray(12, 28);
  const ct = sealed.subarray(28);
  const d = createDecipheriv("aes-256-gcm", key, iv);
  d.setAAD(Buffer.from(aad));
  d.setAuthTag(tag);
  return Buffer.concat([d.update(ct), d.final()]);
}

export const newDataKey = (): Buffer => randomBytes(32);

export const wrapKey = (master: Buffer, dek: Buffer, personId: string): Buffer =>
  seal(master, `key:${personId}`, dek);

export const unwrapKey = (master: Buffer, wrapped: Buffer, personId: string): Buffer =>
  open(master, `key:${personId}`, wrapped);

export function encryptValue(dek: Buffer, personId: string, field: string, plaintext: string): string {
  return `${VERSION}.${seal(dek, `${personId}:${field}`, Buffer.from(plaintext, "utf8")).toString("base64")}`;
}

export function decryptValue(dek: Buffer, personId: string, field: string, ciphertext: string): string {
  const [version, body] = ciphertext.split(".");
  if (version !== VERSION || !body) throw new Error("Unsupported ciphertext format");
  return open(dek, `${personId}:${field}`, Buffer.from(body, "base64")).toString("utf8");
}

/** Lower-case and strip spaces so "21CS 045" and "21cs045" find the same person. */
export const normalizeForLookup = (value: string): string => value.trim().toLowerCase().replace(/\s+/g, "");

/** Keyed blind index: lets us look a value up without storing it in clear. */
export function blindIndex(indexKey: Buffer, field: string, value: string): Buffer {
  return createHmac("sha256", indexKey).update(`${field}\0${normalizeForLookup(value)}`).digest();
}

/** Encrypts a file (for example a proof image) under a person's data key. */
export const encryptBytes = (dek: Buffer, personId: string, label: string, plain: Buffer): Buffer => seal(dek, `${personId}:${label}`, plain);
export const decryptBytes = (dek: Buffer, personId: string, label: string, sealed: Buffer): Buffer => open(dek, `${personId}:${label}`, sealed);
