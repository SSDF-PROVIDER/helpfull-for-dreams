/**
 * Runs once when the Node server starts (not in the Edge runtime).
 * Refuses to start when settings or the database do not match APP_ENV.
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  // Skip during `next build`, which has no database.
  if (process.env.NEXT_PHASE === "phase-production-build") return;

  const { parseEnv } = await import("./lib/env");
  const { assertEnvironment, assertDatabaseMatchesEnv } = await import("./lib/startup-check");
  const { readStoredEnv } = await import("./lib/db");

  const env = parseEnv();
  assertEnvironment(env);
  assertDatabaseMatchesEnv(env, await readStoredEnv());
}
