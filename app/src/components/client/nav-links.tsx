"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { t } from "@/i18n";

/** One menu entry. `group` is the sidebar section it sits under on a wide screen. */
export interface NavItem { href: string; label: string; group?: string }

/** How many entries the phone's bottom bar shows before "More". */
export const TAB_COUNT = 4;

const isHere = (path: string, href: string) => (href === "/staff" || href === "/student" ? path === href : path === href || path.startsWith(`${href}/`));
/** The entry for this page: the most specific one that matches (on /staff/approver/history, "All my claims", not "My claims"). */
export const currentHref = (path: string, items: NavItem[]): string | undefined =>
  items.filter((i) => isHere(path, i.href)).sort((x, y) => y.href.length - x.href.length)[0]?.href;

/**
 * The menu. A single list, laid out by screen width in globals.css: a sidebar grouped by section on a desktop, a
 * row of tabs on a tablet, and on a phone a bottom bar with the first entries and "More", which opens the full
 * list as a sheet. The current page is marked (aria-current) so it is clear to everyone, not only by colour.
 */
export function NavLinks({ items, label }: { items: NavItem[]; label: string }) {
  const path = usePathname() ?? "";
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [path]);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setOpen(false); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  const groups: { name: string; items: NavItem[] }[] = [];
  for (const i of items) {
    const name = i.group ?? "";
    const g = groups.find((x) => x.name === name);
    if (g) g.items.push(i); else groups.push({ name, items: [i] });
  }
  const here = currentHref(path, items);
  const link = (i: NavItem) => <Link href={i.href} aria-current={i.href === here ? "page" : undefined}>{i.label}</Link>;
  const needsMore = items.length > TAB_COUNT + 1;
  const tabs = needsMore ? items.slice(0, TAB_COUNT) : items;
  const moreHere = needsMore && items.slice(TAB_COUNT).some((i) => i.href === here);

  return (
    <div className="nav-wrap" data-open={open ? "true" : "false"}>
      {open ? <button type="button" className="nav-backdrop" aria-label={t("Close the menu")} onClick={() => setOpen(false)} /> : null}
      <nav className="nav" id="main-menu" aria-label={label}>
        {groups.map((g) => (
          <div className="nav-group" key={g.name || "-"}>
            {g.name ? <p className="nav-group-title">{g.name}</p> : null}
            <ul>{g.items.map((i) => <li key={i.href}>{link(i)}</li>)}</ul>
          </div>
        ))}
      </nav>
      <nav className="tabbar" aria-label={t("Quick menu")}>
        <ul>
          {tabs.map((i) => <li key={i.href}>{link(i)}</li>)}
          {needsMore ? (
            <li>
              <button type="button" className={moreHere ? "tab-more is-here" : "tab-more"} aria-expanded={open} aria-controls="main-menu" onClick={() => setOpen((o) => !o)}>
                {open ? t("Close") : t("More")}
              </button>
            </li>
          ) : null}
        </ul>
      </nav>
    </div>
  );
}
