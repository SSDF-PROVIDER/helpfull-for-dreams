import { authorize } from "./permissions";
import type { Role } from "./permissions";

/**
 * Who may trace, and what they see, from the permission matrix: the full audit log (`audit.view` without a scope: sponsors and
 * owners) opens the trace; a student's name only with `student.view_identity`; a search by mobile, email or student ID only with
 * `student.view_contact_and_full_bank` (sponsors). An owner traces the money and the decisions without the student's identity.
 */
export interface TraceViewer { personId: string; roles: readonly Role[] }
const fullAudit = (roles: readonly Role[]): boolean => { const d = authorize(roles, "audit.view"); return d.allowed && d.scope === undefined; };
export const canTrace = fullAudit;
export const seesIdentity = (roles: readonly Role[]) => authorize(roles, "student.view_identity").allowed;
export const findsByContact = (roles: readonly Role[]) => authorize(roles, "student.view_contact_and_full_bank").allowed;
/** The role recorded in the audit log for a trace action: the first of the viewer's roles that grants it. */
export const auditRole = (roles: readonly Role[]): Role | null => roles.find((r) => fullAudit([r])) ?? null;

/** A database id (uuid), checked before it reaches a query. */
export const isUuid = (s: string): boolean => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
