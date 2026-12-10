import { createHash } from "node:crypto";
import { DomainError } from "./domain-error";

import { UPLOAD, UPLOAD_MAX_MB } from "./upload-limits";
import type { UploadMime } from "./upload-limits";
export type { UploadMime };
export { UPLOAD, UPLOAD_MAX_MB };

export class FileError extends DomainError {
  declare code: "empty" | "too_large" | "bad_type" | "infected" | "unknown_document" | "not_allowed" | "not_scanned" | "corrupt" | "removed";
  constructor(code: FileError["code"], message: string, status = 400) { super(code, message, status); }
}

/** Real file type from the first bytes, not from the name or type the browser sent. */
export function detectMime(b: Buffer): UploadMime | null {
  if (b.length > 4 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length > 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "image/png";
  if (b.length > 5 && b.subarray(0, 5).toString("latin1") === "%PDF-") return "application/pdf";
  return null;
}

/** What is wrong with the file, in plain words, or null when it is fine. */
export function fileProblem(b: Buffer): string | null {
  if (b.length === 0 || b.length > UPLOAD.maxBytes) return `the file must be between 1 byte and ${UPLOAD_MAX_MB} MB`;
  if (!detectMime(b)) return "the file must be a JPEG, PNG or PDF";
  return null;
}

/** Type, size and fingerprint of a file, or an error saying why it is refused. */
export function inspectFile(b: Buffer): { mime: UploadMime; sizeBytes: number; sha256: string } {
  if (b.length === 0) throw new FileError("empty", fileProblem(b)!);
  if (b.length > UPLOAD.maxBytes) throw new FileError("too_large", fileProblem(b)!);
  const mime = detectMime(b);
  if (!mime) throw new FileError("bad_type", fileProblem(b)!);
  return { mime, sizeBytes: b.length, sha256: sha256Hex(b) };
}

export const sha256Hex = (b: Buffer): string => createHash("sha256").update(b).digest("hex");
