import { t } from "@/i18n";
import { Alert, Card, DataTable, PageHeader, fmtDate } from "@/components/ui";
import { AppShell, roleLabel, staffNav } from "@/components/shell";
import { ActionButton } from "@/components/client/action-button";
import { ApiForm } from "@/components/client/api-form";
import type { FieldDef } from "@/components/client/api-form";
import { getPool } from "@/lib/db";
import { formatRupees } from "@/lib/money";
import { requireStaff } from "@/lib/page-auth";
import { SETTINGS, SETTING_KEYS, currentRuleSet, scopeOf } from "@/lib/settings";
import type { SettingKey } from "@/lib/settings";
import { pendingFor } from "@/lib/two-person";

export const dynamic = "force-dynamic";
export const metadata = { title: "Fund rules" };

type Def = { kind: "int"; unit: string; min: number; max: number; description: string } | { kind: "enum"; options: readonly string[]; description: string };
const def = (k: SettingKey) => SETTINGS[k] as unknown as Def;
const isPaise = (k: SettingKey) => { const d = def(k); return d.kind === "int" && d.unit === "paise"; };
const show = (k: SettingKey, v: number | string) => (isPaise(k) ? formatRupees(Number(v)) : def(k).kind === "int" ? `${v} ${t((def(k) as { unit: string }).unit)}` : t(String(v)));

/** The field to propose a new value for one setting: rupees for money, a number within its limits, or a choice. */
function valueField(k: SettingKey, now: number | string): FieldDef {
  const d = def(k);
  if (d.kind === "enum") return { name: k, label: t("New value"), type: "select", required: true, defaultValue: String(now), options: d.options.map((o) => ({ value: o, label: t(o) })) };
  if (isPaise(k)) return { name: k, label: t("New value (₹)"), type: "number", rupees: true, required: true, min: String(d.min / 100), defaultValue: String(Number(now) / 100), hint: t("Between {min} and {max}.", { min: formatRupees(d.min), max: formatRupees(d.max) }) };
  return { name: k, label: t("New value ({unit})", { unit: t(d.unit) }), type: "number", required: true, min: String(d.min), defaultValue: String(now), hint: t("Between {min} and {max}.", { min: d.min, max: d.max }) };
}

/** The fund's rules (amounts, limits, time limits). A sponsor proposes a change; a different sponsor approves it, and a new version applies from then. */
export default async function FundRules() {
  const p = await requireStaff({ roles: ["sponsor"] });
  const db = getPool();
  const [rules, pending] = await Promise.all([currentRuleSet(db), pendingFor(db, p.personId)]);
  const waiting = pending.filter((a) => a.kind === "rules.change");
  const keys = SETTING_KEYS.filter((k) => scopeOf(k) === "rules");
  return (
    <AppShell home="/staff" nav={staffNav(p.roles)} roleLabel={roleLabel(p.roles)}>
      <PageHeader title={t("Fund rules")} subtitle={t("Version {v} in force since {when}. A change needs a second sponsor, and claims already made keep the rules they were made under.", { v: rules.version, when: fmtDate(rules.createdAt) })} />
      <div className="stack">
        {waiting.length > 0 ? (
          <Card title={t("Changes waiting for you ({n})", { n: waiting.length })}>
            {waiting.map((a) => (
              <div key={a.id} className="stack" style={{ marginBottom: "1rem" }}>
                <ul>{Object.entries((a.payload.changes ?? a.payload) as Record<string, number | string>).filter(([k]) => k in SETTINGS).map(([k, v]) => (
                  <li key={k}>{t(def(k as SettingKey).description)}: <strong>{show(k as SettingKey, rules.values[k as SettingKey])}</strong> → <strong>{show(k as SettingKey, v)}</strong></li>
                ))}</ul>
                {a.reason ? <p className="muted">{t("Reason given:")} {a.reason}</p> : null}
                <div className="row">
                  <ActionButton endpoint={`/api/settings/${a.id}/approve`} label={t("Approve")} successText={t("Approved. The new rules apply now.")} />
                  {a.initiatedBy !== p.personId ? <ActionButton endpoint={`/api/settings/${a.id}/reject`} label={t("Reject")} variant="secondary" askReason successText={t("Rejected.")} /> : null /* your own request (one-owner mode): approve it or let it expire */}
                </div>
              </div>
            ))}
          </Card>
        ) : null}
        <Alert kind="info" title={t("To change a rule, open it below, enter the new value and say why. Another sponsor then approves it under Waiting for you or on this page.")} />
        <DataTable caption={t("Rules in force")} rowKey={(k) => k} rows={keys} columns={[
          { header: t("Rule"), cell: (k) => t(def(k).description) },
          { header: t("Now"), cell: (k) => <strong>{show(k, rules.values[k])}</strong> },
          { header: t("Change"), cell: (k) => (
            <details className="more">
              <summary>{t("Propose a change")}</summary>
              <ApiForm endpoint="/api/settings/propose" submitLabel={t("Ask for approval")} success={t("Sent. A different sponsor now has to approve it. If you are the only sponsor, approve it yourself under Waiting for you.")} nest={{ changes: [k] }} fields={[
                valueField(k, rules.values[k]),
                { name: "reason", label: t("Why is it changing?"), type: "textarea", required: true, maxLength: 500 },
              ]} />
            </details>
          ) },
        ]} />
      </div>
    </AppShell>
  );
}
