import { DomainError } from "./domain-error";
import { json } from "./http";

/** Turns an error the app throws on purpose into its response (code, message, status); anything else is rethrown. */
export function domainErrorResponse(e: unknown): Response {
  if (e instanceof DomainError) return json({ error: e.code, message: e.message, ...e.extra }, e.status);
  throw e;
}
