import type { ReactNode } from "react";
import Link from "next/link";
import { t, tr } from "@/i18n";
import type { Role } from "@/lib/permissions";
import { connection } from "next/server";
import { supportEmail } from "@/lib/env";
import { reportAccess } from "@/lib/report-access";
import { canTrace } from "@/lib/trace-access";
import { NavLinks } from "./client/nav-links";
import type { NavItem } from "./client/nav-links";
import { SignOut } from "./client/sign-out";

/**
 * The signed-in frame: brand, who you are, sign out, and the menu for your role. One menu, shown three ways by
 * screen width (see globals.css): a bottom tab bar with "More" on phones, a row of tabs on tablets, and a
 * sidebar grouped by section on desktops.
 */
export function AppShell({ home, nav, roleLabel, children }: { home: string; nav: NavItem[]; roleLabel: string; children: ReactNode }) {
  return (
    <div className="app-frame">
      <header className="shell-header">
        <div className="shell-bar">
          <Link href={home} className="brand">SSDF</Link>
          <div className="row"><span className="muted">{roleLabel}</span><SignOut to={home === "/staff" ? "/staff/login" : "/"} /></div>
        </div>
      </header>
      <NavLinks items={nav} label={t("Main menu")} />
      <main id="main" className="page" tabIndex={-1}>{children}</main>
      {home === "/student" ? <ContactLine /> : null}
    </div>
  );
}

/** `contact`: end with where to email questions. Off for a page that must be built ahead (the offline page), as the address is read per request. */
export function PublicFrame({ children, narrow = true, contact = true }: { children: ReactNode; narrow?: boolean; contact?: boolean }) {
  return (
    <>
      <header className="shell-header"><div className="shell-bar"><Link href="/" className="brand">SSDF</Link></div></header>
      <main id="main" className={narrow ? "page-narrow" : "page"} tabIndex={-1}>{children}</main>
      {contact ? <ContactLine /> : null}
    </>
  );
}

/**
 * Where students email their questions (SUPPORT_EMAIL), at the foot of public and student pages. Nothing when it is not set.
 * Read when the page is shown (connection()), so a changed address shows after a restart, never one frozen at build time.
 */
export async function ContactLine() {
  await connection();
  const email = supportEmail();
  if (!email) return null;
  return (
    <footer className="contact-line">
      {t("Questions? Email")} <a href={`mailto:${email}`}>{email}</a>
    </footer>
  );
}

const ROLE_WORDS: Record<Role, string> = { student: tr("Student"), approver: tr("Approver"), sponsor: tr("Sponsor"), admin: tr("Admin"), owner: tr("Owner"), volunteer: tr("Volunteer"), reviewer: tr("Reviewer") };
/** The owner is always a sponsor too, so "Owner" says it all: the label never shows both. */
export const roleLabel = (roles: Role[]): string => roles.filter((r) => !(r === "sponsor" && roles.includes("owner"))).map((r) => t(ROLE_WORDS[r])).join(", ");

/** The student's menu, the same on every student page. The first four are the phone's bottom tabs. */
export const studentNav = (): NavItem[] => [
  { href: "/student", label: t("Home") }, { href: "/student/claims", label: t("My claims") },
  { href: "/student/notifications", label: t("Notifications") }, { href: "/student/profile", label: t("Profile") },
  { href: "/student/returns", label: t("Money I return") }, { href: "/student/tickets", label: t("My help requests") }, { href: "/student/wellbeing", label: t("Someone to talk to") }, { href: "/student/incident", label: t("Report a problem") }, { href: "/student/privacy", label: t("Privacy") },
];

/**
 * The menu for each role, in the order it is shown; `group` is the sidebar section. A sponsor (and the owner, who is
 * always a sponsor) starts with Money. An approver starts with their claims. Admins deliberately have no claims,
 * money or reports (plan section 1). The first four items are the phone's bottom tabs.
 */
export function staffNav(roles: Role[]): NavItem[] {
  const sponsor = roles.includes("sponsor"), approver = roles.includes("approver"), admin = roles.includes("admin"), owner = roles.includes("owner");
  const items: NavItem[] = [];
  const add = (group: string, ...xs: Omit<NavItem, "group">[]) => items.push(...xs.map((x) => ({ ...x, group })));
  if (sponsor) add(t("Money"), { href: "/staff/sponsor/money", label: t("Money") });
  // A volunteer only pays what is approved (requirements v1.1): the Pay list, and their own actions.
  if (roles.includes("volunteer") && !sponsor) add(t("Money"), { href: "/staff/volunteer/pay", label: t("Payments to make") });
  if (approver) add(t("Claims"), { href: "/staff/approver", label: t("My claims") }, { href: "/staff/approver/history", label: t("All my claims") });
  // A reviewer reads only the claims a sponsor asked them about (requirements v1.1, section 2).
  if (roles.includes("reviewer")) add(t("Claims"), { href: "/staff/reviewer", label: t("Asked to advise") });
  if (admin || (!sponsor && !approver)) add(t("Start"), { href: "/staff", label: t("Home") });
  add(t("Claims"), { href: "/staff/approvals", label: t("Waiting for you") });
  if (canTrace(roles)) add(t("Claims"), { href: "/staff/claims", label: t("All claims") });
  if (sponsor) {
    add(t("Claims"), { href: "/staff/sponsor/claims", label: t("Claims to decide") }, { href: "/staff/sponsor/post-checks", label: t("Post-checks") }, { href: "/staff/sponsor/tickets", label: t("Help requests") });
    add(t("People and rules"), { href: "/staff/sponsor/approvers", label: t("Approvers") }, { href: "/staff/sponsor/categories", label: t("Categories") }, { href: "/staff/sponsor/rules", label: t("Fund rules") });
  }
  if (admin) add(t("Students"),
    { href: "/staff/admin/students", label: t("Students") }, { href: "/staff/admin/graduation", label: t("Graduation") },
    { href: "/staff/admin/fallback", label: t("ID cards") }, { href: "/staff/admin/recovery", label: t("Lost access") },
  );
  if (owner) add(t("Fund setup"), { href: "/staff/owner/team", label: t("Team") }, { href: "/staff/owner/settings", label: t("Global settings") }, { href: "/staff/owner/wellbeing", label: t("Well-being") }, { href: "/staff/owner/incidents", label: t("Incidents") });
  // FR-15: anyone on the team may report an incident; only the owners read reports.
  add(t("Records"), { href: "/staff/incident", label: t("Report an incident") });
  if (canTrace(roles)) add(t("Records"), { href: "/staff/trace", label: t("Trace") });
  if (reportAccess(roles)) add(t("Records"), { href: "/staff/reports", label: t("Reports") });
  add(t("Records"), { href: "/staff/audit", label: owner || sponsor ? t("Audit log") : t("My actions") });
  return items;
}

/**
 * Where a staff member starts: Money for a sponsor (and the owner), their claims for an approver, the home page for the rest.
 * An admin always starts at home: their counts (sign-up proofs, lost access, graduation) are only there.
 */
export function staffStart(roles: Role[]): string {
  if (roles.includes("admin")) return "/staff";
  if (roles.includes("sponsor")) return "/staff/sponsor/money";
  if (roles.includes("approver")) return "/staff/approver";
  if (roles.includes("volunteer")) return "/staff/volunteer/pay";
  if (roles.includes("reviewer")) return "/staff/reviewer";
  return "/staff";
}
