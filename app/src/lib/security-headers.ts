/** Headers sent with every response. Kept apart from next.config.ts so a test can read them. */
export const SECURITY_HEADERS = [
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "no-referrer" },
  // the camera is only for the proof upload on our own pages; nothing else is needed
  { key: "Permissions-Policy", value: "camera=(self), microphone=(), geolocation=(), payment=()" },
  { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
  { key: "Cross-Origin-Opener-Policy", value: "same-origin" },
] as const;

/**
 * The one exception to "never in a frame": a claim document, shown by our own viewer page (#52). Only our own pages may
 * frame it. Listed after the rule for every path, so these values win for this path.
 */
export const DOCUMENT_VIEWER_PATH = "/api/approver/claims/:id/documents/:versionId";
export const DOCUMENT_FRAME_HEADERS = [
  { key: "X-Frame-Options", value: "SAMEORIGIN" },
  { key: "Content-Security-Policy", value: "frame-ancestors 'self'" },
] as const;
