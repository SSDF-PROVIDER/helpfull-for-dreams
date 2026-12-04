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
});

export type Env = z.infer<typeof schema>;

export function parseEnv(source: Record<string, string | undefined> = process.env): Env {
  const result = schema.safeParse(source);
  if (!result.success) {
    const problems = result.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid environment: ${problems}`);
  }
  return result.data;
}
