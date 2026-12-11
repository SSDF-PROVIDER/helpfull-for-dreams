import type { ReactNode } from "react";
import Link from "next/link";
import { t, tr } from "@/i18n";
import type { Role } from "@/lib/permissions";
import { reportAccess } from "@/lib/report-access";
import { canTrace } from "@/lib/trace-access";
import { NavLinks } from "./client/nav-links";
import type { NavItem } from "./client/nav-links";
import { SignOut } from "./client/sign-out";

/** The signed-in frame: brand, who you are, sign out, and the menu for your role. */
export function AppShell({ home, nav, roleLabel, children }: { home: string; nav: NavItem[]; roleLabel: string; children: ReactNode }) {
  return (
    <>
      <header className="shell-header">
        <div className="shell-bar">
          <Link href={home} className="brand">SSDF</Link>
          <div className="row"><span className="muted">{roleLabel}</span><SignOut to={home === "/staff" ? "/staff/login" : "/"} /></div>
        </div>
        <NavLinks items={nav} label={t("Main menu")} />
      </header>
      <main id="main" className="page" tabIndex={-1}>{children}</main>
    </>
  );
}

export function PublicFrame({ children, narrow = true }: { children: ReactNode; narrow?: boolean }) {
  return (
    <>
      <header className="shell-header"><div className="shell-bar"><Link href="/" className="brand">SSDF</Link></div></header>
      <main id="main" className={narrow ? "page-narrow" : "page"} tabIndex={-1}>{children}</main>
    </>
  );
}

const ROLE_WORDS: Record<Role, string> = { student: tr("Student"), approver: tr("Approver"), sponsor: tr("Sponsor"), admin: tr("Admin"), owner: tr("Owner") };
export const roleLabel = (roles: Role[]): string => roles.map((r) => t(ROLE_WORDS[r])).join(", ");

/** The student's menu, the same on every student page. */
export const studentNav = (): NavItem[] => [{ href: "/student", label: t("Home") }, { href: "/student/claims", label: t("My claims") }, { href: "/student/tickets", label: t("My help requests") }, { href: "/student/privacy", label: t("Privacy") }];

/** The menu for each role. Admins deliberately have no claims, money or reports (plan section 1). */
export function staffNav(roles: Role[]): NavItem[] {
  const items: NavItem[] = [{ href: "/staff", label: t("Home") }, { href: "/staff/approvals", label: t("Waiting for you") }];
  if (roles.includes("approver")) items.push({ href: "/staff/approver", label: t("My claims") });
  if (roles.includes("owner")) items.push({ href: "/staff/owner/team", label: t("Team") }, { href: "/staff/owner/settings", label: t("Global settings") });
  if (roles.includes("sponsor")) items.push({ href: "/staff/sponsor/claims", label: t("Claims to decide") }, { href: "/staff/sponsor/categories", label: t("Categories") }, { href: "/staff/sponsor/tickets", label: t("Help requests") }, { href: "/staff/sponsor/post-checks", label: t("Post-checks") });
  if (roles.includes("admin")) items.push(
    { href: "/staff/admin/students", label: t("Students") }, { href: "/staff/admin/graduation", label: t("Graduation") },
    { href: "/staff/admin/rolllist", label: t("Roll list") }, { href: "/staff/admin/fallback", label: t("Sign-up proofs") }, { href: "/staff/admin/recovery", label: t("Lost access") },
  );
  if (canTrace(roles)) items.push({ href: "/staff/trace", label: t("Trace") });
  if (reportAccess(roles)) items.push({ href: "/staff/reports", label: t("Reports") });
  items.push({ href: "/staff/audit", label: roles.includes("owner") || roles.includes("sponsor") ? t("Audit log") : t("My actions") });
  return items;
}
