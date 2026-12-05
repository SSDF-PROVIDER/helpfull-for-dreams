import { t, tr } from "@/i18n";
import { Badge } from "@/components/ui";

/** A status as a coloured badge with its word, so it never relies on colour alone. Safe to call from server pages. */
export const statusBadge = (status: string) => {
  const tone = status === "active" ? "ok" : status === "suspended" || status === "dropped_out" ? "danger" : status === "graduated" ? "info" : "neutral";
  const words: Record<string, string> = { active: tr("Active"), suspended: tr("Suspended"), dropped_out: tr("Dropped out"), graduated: tr("Graduated"), expired: tr("Expired"), invited: tr("Invited"), deactivated: tr("Deactivated") };
  return <Badge tone={tone}>{t(words[status] ?? status)}</Badge>;
};
