import { t } from "@/i18n";
import { Card, DataTable, PageHeader, fmtDate } from "@/components/ui";
import { AppShell, roleLabel, staffNav } from "@/components/shell";
import { VerifyChain } from "@/components/client/admin-tools";
import { getPool } from "@/lib/db";
import { requireStaff } from "@/lib/page-auth";
import { listAudit } from "@/lib/staff-admin";
import type { AuditRow } from "@/lib/staff-admin";

export const dynamic = "force-dynamic";
export const metadata = { title: "Audit log" };

export default async function Audit({ searchParams }: { searchParams: Promise<{ action?: string; entity?: string; subject?: string; day?: string; before?: string }> }) {
  const p = await requireStaff();
  const q = await searchParams;
  // From the trace search: one person (what was done about them, and by them), or one day in India.
  const subject = q.subject && /^[0-9a-f-]{36}$/i.test(q.subject) ? q.subject : undefined;
  const day = q.day && /^\d{4}-\d{2}-\d{2}$/.test(q.day) && !Number.isNaN(Date.parse(`${q.day}T00:00:00+05:30`)) ? q.day : undefined;
  const from = day ? new Date(`${day}T00:00:00+05:30`) : undefined;
  const to = from ? new Date(from.getTime() + 86_400_000) : undefined;
  const { rows, scope, next } = await listAudit(getPool(), p, { action: q.action || undefined, entityId: q.entity || undefined, subjectPersonId: subject, from, to, before: q.before ? Number(q.before) : undefined, limit: 50 });
  const all = scope === "all";
  const more = next ? `?${new URLSearchParams({ ...(q.action ? { action: q.action } : {}), ...(q.entity ? { entity: q.entity } : {}), ...(subject ? { subject } : {}), ...(day ? { day } : {}), before: String(next) })}` : null;
  return (
    <AppShell home="/staff" nav={staffNav(p.roles)} roleLabel={roleLabel(p.roles)}>
      <PageHeader title={all ? t("Audit log") : t("My actions")} subtitle={all ? t("Everything that was done, who did it, and why. Values are never shown here.") : t("What you have done in the app.")} />
      <div className="stack">
        {all ? <Card title={t("Is the log intact?")}><p>{t("Each entry is chained to the one before it, so any change or deletion is detectable.")}</p><VerifyChain /></Card> : null}
        <form method="get" className="row" aria-label={t("Filter the log")}>
          <div className="field"><label htmlFor="f-action">{t("Action starts with")}</label><input id="f-action" name="action" className="input" defaultValue={q.action} placeholder="student." /></div>
          <div className="field"><label htmlFor="f-entity">{t("About this reference")}</label><input id="f-entity" name="entity" className="input" defaultValue={q.entity} /></div>
          <div className="field"><label htmlFor="f-day">{t("On this day")}</label><input id="f-day" name="day" type="date" className="input" defaultValue={day} /></div>
          {subject ? <input type="hidden" name="subject" value={subject} /> : null}
          <button className="btn btn-secondary" type="submit" style={{ alignSelf: "end" }}>{t("Filter")}</button>
        </form>
        <DataTable<AuditRow> caption={t("Audit log entries")} rows={rows} rowKey={(r) => String(r.seq)} empty={t("No entries match.")} columns={[
          { header: t("No."), cell: (r) => r.seq },
          { header: t("When"), cell: (r) => fmtDate(r.at) },
          ...(all ? [{ header: t("Who"), cell: (r: AuditRow) => (r.actorName ?? (r.actor ? t("Someone") : t("System"))) + (r.actorRole ? ` (${r.actorRole})` : "") }] : []),
          { header: t("Action"), cell: (r) => <span className="mono">{r.action}</span> },
          { header: t("About"), cell: (r) => <span className="mono">{r.entityType}: {r.entityId.slice(0, 16)}</span> },
          { header: t("Why"), cell: (r) => r.reason ?? (r.fieldNames.length ? t("Changed: {fields}", { fields: r.fieldNames.join(", ") }) : "-") },
        ]} />
        {more ? <p><a className="btn btn-secondary" href={more}>{t("Older entries")}</a></p> : null}
      </div>
    </AppShell>
  );
}
