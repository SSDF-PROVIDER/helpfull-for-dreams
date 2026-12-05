import { withSession } from "@/lib/authz";
import { json } from "@/lib/http";
import { stepUpValid } from "@/lib/sessions";

export const GET = withSession(async (_req, principal) =>
  json({ personId: principal.personId, roles: principal.roles, stepUpValid: stepUpValid(principal.stepUpAt ?? null) }),
);
