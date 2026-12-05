import type { Env } from "./env";

import { DEV_INDEX_KEY, DEV_MASTER_KEY } from "./dev-keys";
// The well-known development keys are defined once, in dev-keys.ts. Never allowed in production.
export { DEV_INDEX_KEY, DEV_MASTER_KEY };

/**
 * Rules that tie the environment name to its settings so that a staging
 * config can never run against production (and the reverse).
 * Pure function: returns a list of problems, empty when everything matches.
 */
export function environmentProblems(env: Env): string[] {
  const problems: string[] = [];

  // Staging and development use fake SMS and test data only.
  if (env.APP_ENV !== "production" && env.SMS_PROVIDER !== "fake") {
    problems.push(`APP_ENV=${env.APP_ENV} must use SMS_PROVIDER=fake`);
  }
  // Production must never send fake SMS or point at a local database.
  if (env.APP_ENV === "production") {
    if (env.SMS_PROVIDER !== "real") problems.push("APP_ENV=production must use SMS_PROVIDER=real");
    const host = new URL(env.DATABASE_URL).hostname;
    if (host === "localhost" || host === "127.0.0.1") {
      problems.push("APP_ENV=production must not use a localhost database");
    }
    if (env.MASTER_KEY === DEV_MASTER_KEY || env.INDEX_KEY === DEV_INDEX_KEY) {
      problems.push("APP_ENV=production must not use the development encryption keys");
    }
    if (env.SCAN_PROVIDER !== "clamd") problems.push("APP_ENV=production must use SCAN_PROVIDER=clamd (real virus scanning)");
    if (!env.PUBLIC_BASE_URL.startsWith("https://")) {
      problems.push("APP_ENV=production requires an https PUBLIC_BASE_URL");
    }
  }
  return problems;
}

/** Throws when the database was created for a different environment. */
export function assertDatabaseMatchesEnv(env: Env, storedEnv: string | null): void {
  if (storedEnv !== null && storedEnv !== env.APP_ENV) {
    throw new Error(
      `Database belongs to environment "${storedEnv}" but APP_ENV is "${env.APP_ENV}". Refusing to start.`,
    );
  }
}

export function assertEnvironment(env: Env): void {
  const problems = environmentProblems(env);
  if (problems.length > 0) {
    throw new Error(`Environment check failed: ${problems.join("; ")}`);
  }
}
