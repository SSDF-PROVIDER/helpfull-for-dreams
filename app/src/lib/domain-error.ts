/**
 * Base for every error the app throws on purpose (wrong input, not allowed, already done...). It carries the
 * code the screens show in plain words and the HTTP status, so one function (api.ts) turns any of them into a
 * response and no route needs its own try/catch ladder.
 */
export class DomainError extends Error {
  constructor(public code: string, message: string, public status = 400, public extra: Record<string, unknown> = {}) {
    super(message);
    this.name = new.target.name;
  }
}

/** Picks the status for a code from a table, 400 by default. */
export const statusFor = (table: Record<string, number>, code: string): number => table[code] ?? 400;
