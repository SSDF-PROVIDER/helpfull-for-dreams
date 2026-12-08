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

/**
 * Every server error is counted for the error-rate alert (issue #80, lib/monitoring.ts): the route's pattern (never its ids or
 * query), the error's type and a fingerprint, not its message. Next.js's own redirect and not-found signals are not errors.
 * Recording must never cause a second failure, so its own errors are only logged.
 */
export async function onRequestError(error: unknown, _request: Readonly<{ path: string }>, context: Readonly<{ routePath: string; routeType: string }>) {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const digest = (error as { digest?: unknown } | null)?.digest;
  if (typeof digest === "string" && digest.startsWith("NEXT_")) return;
  try {
    const { recordError } = await import("./lib/monitoring");
    const { getPool } = await import("./lib/db");
    const source = context.routeType === "action" ? "action" : context.routeType === "render" ? "render" : "request";
    await recordError(getPool(), { source, location: context.routePath, error });
  } catch (e) {
    console.error("could not record a server error:", e instanceof Error ? e.message : e);
  }
}
