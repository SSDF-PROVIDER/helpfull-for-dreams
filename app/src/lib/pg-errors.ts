/** The constraint a unique-index violation hit (so the caller can say what was duplicated), or undefined. */
export function uniqueViolation(e: unknown): string | undefined {
  const err = e as { code?: string; constraint?: string };
  return err.code === "23505" ? err.constraint ?? "" : undefined;
}
