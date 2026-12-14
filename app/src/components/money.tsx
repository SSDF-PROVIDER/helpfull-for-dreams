import type { ReactNode } from "react";
import Link from "next/link";
import { t, tr } from "@/i18n";
import type { Principal } from "@/lib/authz";
import { TRANSFER_MODES } from "@/lib/money";
import { AppShell, roleLabel, staffNav } from "./shell";
import { PageHeader } from "./ui";

/** The sections of the sponsors' money area, in the order the work usually goes. */
export const MONEY_SECTIONS = [
  { href: "/staff/sponsor/money", label: tr("Overview") },
  { href: "/staff/sponsor/money/pay", label: tr("Ready to pay") },
  { href: "/staff/sponsor/money/payments", label: tr("Payments") },
  { href: "/staff/sponsor/money/batches", label: tr("Bank batches") },
  { href: "/staff/sponsor/money/donations", label: tr("Donations") },
  { href: "/staff/sponsor/money/statements", label: tr("Bank statements") },
  { href: "/staff/sponsor/money/recovery", label: tr("Money to recover") },
  { href: "/staff/sponsor/money/bank-checks", label: tr("Bank details to check") },
] as const;
export type MoneySection = (typeof MONEY_SECTIONS)[number]["href"];

/** The frame of every money page: the staff menu, the page title, and a row of the money sections (scrolls sideways on a phone). */
export function MoneyFrame({ p, current, title, subtitle, children }: { p: Principal; current: MoneySection; title: string; subtitle?: string; children: ReactNode }) {
  return (
    <AppShell home="/staff" nav={staffNav(p.roles)} roleLabel={roleLabel(p.roles)}>
      <nav className="subnav" aria-label={t("Money sections")}>
        <ul>
          {MONEY_SECTIONS.map((s) => <li key={s.href}><Link href={s.href} aria-current={s.href === current ? "page" : undefined}>{t(s.label)}</Link></li>)}
        </ul>
      </nav>
      <PageHeader title={title} subtitle={subtitle} />
      <div className="stack">{children}</div>
    </AppShell>
  );
}

/** How the money moved, for a select field. */
export const modeOptions = (modes: readonly string[] = TRANSFER_MODES) => modes.map((m) => ({ value: m, label: m.toUpperCase() }));

/** Today in India, as YYYY-MM-DD, for a date field's starting value. */
export const todayIst = (): string => new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);

/** A link to a claim's full trace (sponsors can open every claim's trace). */
export function ClaimLink({ id, refText }: { id: string; refText: string }) {
  return <Link href={`/staff/trace/claims/${id}`}>{refText}</Link>;
}
