import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { AUTH } from "./auth-config";
import { getPool } from "./db";
import type { Principal } from "./authz";
import { hasAcceptedConfidentiality } from "./confidentiality";
import { CONFIDENTIAL_ROLES } from "./permissions";
import type { Role } from "./permissions";
import { resolveSession } from "./sessions";

/** Who is signed in, for server-rendered pages (reads the session cookie). */
export async function currentPrincipal(): Promise<Principal | null> {
  const token = (await cookies()).get(AUTH.cookieName)?.value;
  if (!token) return null;
  const s = await resolveSession(getPool(), token);
  return s ? { personId: s.personId, roles: s.roles, sessionId: s.sessionId, stepUpAt: s.stepUpAt } : null;
}

export const isStaff = (p: Principal) => p.roles.some((r) => r !== "student");

/**
 * Every page under /staff calls this first. Not signed in goes to the sign-in page, a student goes to the
 * student area, and someone without the right role gets "not found" (we do not confirm the page exists).
 * Anyone who holds the approver role and has not accepted the confidentiality agreement is sent to it first (issue #47), except on the agreement page itself.
 * A test fails if a staff page forgets to call it.
 */
export async function requireStaff(opts: { roles?: Role[]; beforeAgreement?: boolean } = {}): Promise<Principal> {
  const p = await currentPrincipal();
  if (!p) redirect("/staff/login");
  if (!isStaff(p)) redirect("/student");
  if (opts.roles && !p.roles.some((r) => opts.roles!.includes(r))) notFound();
  if (!opts.beforeAgreement && p.roles.some((r) => (CONFIDENTIAL_ROLES as readonly string[]).includes(r)) && !(await hasAcceptedConfidentiality(getPool(), p.personId))) redirect("/staff/approver/agreement");
  return p;
}

export async function requireStudent(): Promise<Principal> {
  const p = await currentPrincipal();
  if (!p) redirect("/student/login");
  if (isStaff(p)) redirect("/staff");
  return p;
}
