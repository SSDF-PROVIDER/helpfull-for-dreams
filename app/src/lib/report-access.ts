import { authorize } from "./permissions";
import type { Role } from "./permissions";
import { auditRole, canTrace } from "./trace-access";

/**
 * Who sees the reports (#77), from the matrix row "Full audit log, reports": sponsors and owners every report ("all"), an
 * approver only their own row of the approver report ("own"), anyone else none (null). Kept apart from reports.ts so the menu
 * can use it without the database code.
 */
export function reportAccess(roles: readonly Role[]): "all" | "own" | null {
  if (canTrace(roles)) return "all"; // the same matrix row, without a scope
  return authorize(roles, "audit.view").allowed && roles.includes("approver") ? "own" : null;
}

/** The role written in the audit log for a report download: the first role that sees every report, else approver (own row). */
export const reportRole = (roles: readonly Role[]): Role => auditRole(roles) ?? "approver";
