import { DomainError } from "./domain-error";
import { json } from "./http";
import { domainErrorResponse } from "./route-errors";
import { TwoPersonError } from "./two-person";

/** Approver management routes (#46): domain errors as usual, and the two-person rule's refusals as 403. */
export function approverErrorResponse(e: unknown): Response {
  if (e instanceof TwoPersonError) return json({ error: e.code, message: e.message }, 403);
  if (e instanceof DomainError) return domainErrorResponse(e);
  throw e;
}
