"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";

export interface NavItem { href: string; label: string }

/** The navigation list. The current page is marked (aria-current) so it is clear to everyone, not only by colour. */
export function NavLinks({ items, label }: { items: NavItem[]; label: string }) {
  const path = usePathname();
  return (
    <nav className="nav" aria-label={label}>
      <ul>
        {items.map((i) => {
          const here = i.href === "/staff" || i.href === "/student" ? path === i.href : path === i.href || path.startsWith(`${i.href}/`);
          return <li key={i.href}><Link href={i.href} aria-current={here ? "page" : undefined}>{i.label}</Link></li>;
        })}
      </ul>
    </nav>
  );
}
