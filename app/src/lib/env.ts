import { z } from "zod";

/**
 * Typed, validated environment. The app refuses to start on a bad value
 * (plan section 15: a startup check refuses to start if the environment
 * and settings don't match).
 */
const schema = z.object({
  APP_ENV: z.enum(["development", "test", "staging", "production"]),
  DATABASE_URL: z.string().url(),
  SMS_PROVIDER: z.enum(["fake", "real"]),
  PUBLIC_BASE_URL: z.string().url(),
  // Virus scanning: ClamAV over its network port, or a fake scanner for development and tests. Production refuses the fake one.
  SCAN_PROVIDER: z.enum(["fake", "clamd"]).default("fake"),
  CLAMD_HOST: z.string().min(1).default("127.0.0.1"),
  CLAMD_PORT: z.coerce.number().int().min(1).max(65535).default(3310),
  // Monitoring (#80): the disk to watch and the alert levels for owners. The defaults suit the plan's single server.
  MONITOR_DISK_PATH: z.string().min(1).default("/"),
  MONITOR_DISK_FREE_PCT: z.coerce.number().int().min(1).max(90).default(15),
  MONITOR_ERRORS_PER_HOUR: z.coerce.number().int().min(1).max(100_000).default(20),
  MONITOR_JOB_FAILURES: z.coerce.number().int().min(1).max(20).default(3),
  MONITOR_WORKER_STALE_MINUTES: z.coerce.number().int().min(2).max(1440).default(10),
  // Optional. SMTP_URL turns on real email; DLT_TEMPLATE_IDS maps template keys to registered DLT ids (JSON).
  SMTP_URL: z.string().url().optional(),
  EMAIL_FROM: z.string().max(200).optional(),
  DLT_TEMPLATE_IDS: z.string().optional(),
  // Optional. Where students email their questions, shown at the foot of public and student pages. Change it any time.
  SUPPORT_EMAIL: z.string().email().max(200).optional(),
  // Optional. The trust as printed on donation receipts. TRUST_80G_REGISTRATION (the 80G approval number)
  // adds the tax-deduction wording; leave it unset until the trust is registered.
  TRUST_NAME: z.string().max(200).optional(),
  TRUST_ADDRESS: z.string().max(500).optional(),
  TRUST_PAN: z.string().regex(/^[A-Z]{5}[0-9]{4}[A-Z]$/, "must be a PAN like AAATS1234Q").optional(),
  TRUST_80G_REGISTRATION: z.string().max(100).optional(),
  // 32-byte keys, base64. MASTER_KEY wraps each person's data key; INDEX_KEY
  // builds the blind lookup hashes. Generate with: openssl rand -base64 32
  MASTER_KEY: z.string().refine((v) => Buffer.from(v, "base64").length === 32, "must be 32 bytes, base64"),
  INDEX_KEY: z.string().refine((v) => Buffer.from(v, "base64").length === 32, "must be 32 bytes, base64"),
});

export type Env = z.infer<typeof schema>;
/** Where students email their questions, or undefined. Reads only this setting, so it also works where the others are absent (a page built ahead). */
export const supportEmail = (source: Record<string, string | undefined> = process.env): string | undefined => schema.shape.SUPPORT_EMAIL.safeParse(source.SUPPORT_EMAIL).data;

/** Every setting the app reads, so a test can check that each one is documented. */
export const ENV_KEYS = Object.keys(schema.shape);

export function parseEnv(source: Record<string, string | undefined> = process.env): Env {
  const result = schema.safeParse(source);
  if (!result.success) {
    const problems = result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid environment: ${problems}`);
  }
  return result.data;
}
