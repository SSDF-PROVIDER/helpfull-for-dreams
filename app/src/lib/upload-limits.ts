/** What an uploaded file may be. Plain constants, so screens and server code share one definition. */
export const UPLOAD = { maxBytes: 5 * 1024 * 1024, mimeTypes: ["image/jpeg", "image/png", "application/pdf"] } as const;
export type UploadMime = (typeof UPLOAD.mimeTypes)[number];
export const UPLOAD_MAX_MB = UPLOAD.maxBytes / (1024 * 1024);
