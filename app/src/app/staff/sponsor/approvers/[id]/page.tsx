import { notFound } from "next/navigation";
import { t } from "@/i18n";
import { Alert, Badge, Card, LinkButton, PageHeader, TextField, Button, fmtDate } from "@/components/ui";
import { AppShell, roleLabel, staffNav } from "@/components/shell";
import { ActionButton } from "@/components/client/action-button";
import { ApiForm } from "@/components/client/api-form";
import { listApprovers, listConflicts } from "@/lib/approvers";
import { getClaim } from "@/lib/claims";
import { displayName } from "@/lib/personal-data";
import { getPool } from "@/lib/db";
import { formatRupees } from "@/lib/money";
import { requireStaff } from "@/lib/page-auth";
import { QUERY_MIN, traceSearch } from "@/lib/trace";
import { isUuid } from "@/lib/trace-access";

export const dynamic = "force-dynamic";
export const metadata = { title: "Approver" };

/** One approver: change limits (widening waits for a second sponsor), pause or resume, deactivate, and conflicts with students. */
export default async function ApproverDetail({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ student?: string }> }) {
  const p = await requireStaff({ roles: ["sponsor"] });
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const db = getPool();
  const a = (await listApprovers(db)).find((x) => x.personId === id);
  if (!a) notFound();
  const conflicts = await listConflicts(db, id);
  const q = ((await searchParams).student ?? "").trim();
  // A student is found by their student ID, email or mobile, or through one of their claims' reference.
  const found: { personId: string; name: string; why: string }[] = [];
  for (const h of q.length >= QUERY_MIN ? await traceSearch(db, p, q) : []) {
    const hit = h.kind === "person" ? { personId: h.personId, name: h.name, why: h.why }
      : h.kind === "claim" ? await getClaim(db, h.claimId).then(async (c) => (c ? { personId: c.studentPersonId, name: await displayName(db, c.studentPersonId), why: t("student of {ref}", { ref: h.ref }) } : null))
      : null;
    if (hit && hit.personId !== id && !found.some((f) => f.personId === hit.personId)) found.push(hit);
  }
  const base = `/api/sponsor/approvers/${id}`;
  return (
    <AppShell home="/staff" nav={staffNav(p.roles)} roleLabel={roleLabel(p.roles)}>
      <p><LinkButton href="/staff/sponsor/approvers" variant="ghost">{t("All approvers")}</LinkButton></p>
      <PageHeader title={a.name ?? t("(no name)")} subtitle={t("{status} · {open} open claims · term until {until}", { status: t(a.status), open: a.openClaims, until: fmtDate(a.termUntil) })} />
      <div className="stack">
        {a.status === "paused" ? <Alert kind="warning" title={t("Paused")}><p>{a.pauseReason}</p></Alert> : null}
        {!a.agreementAcceptedAt ? <Alert kind="warning" title={t("They have not accepted the confidentiality agreement in force, so they cannot open claims yet.")} /> : null}
        <div className="cols-2">
          <Card title={t("Limits")}>
            <ul>
              <li>{t("Largest claim")}: <strong>{formatRupees(a.limitPaise)}</strong></li>
              <li>{t("Daily cap")}: <strong>{formatRupees(a.dailyCapPaise)}</strong> ({t("{amount} approved today", { amount: formatRupees(a.approvedTodayPaise) })})</li>
              <li>{t("Health claims")}: <strong>{a.healthCleared ? t("Yes") : t("No")}</strong></li>
            </ul>
            <ApiForm endpoint={base} submitLabel={t("Save changes")} success={t("Saved. If it widens what they may do, a second sponsor approves it first.")} nest={{ changes: ["limitPaise", "dailyCapPaise", "healthCleared", "renewTerm"] }} fields={[
              { name: "limitPaise", label: t("Largest claim (₹)"), type: "number", rupees: true, defaultValue: String(a.limitPaise / 100) },
              { name: "dailyCapPaise", label: t("Daily cap (₹)"), type: "number", rupees: true, defaultValue: String(a.dailyCapPaise / 100) },
              { name: "healthCleared", label: t("May see health claims"), type: "checkbox", defaultValue: a.healthCleared ? "on" : "" },
              { name: "renewTerm", label: t("Renew their term"), type: "checkbox" },
              { name: "reason", label: t("Why"), type: "textarea", required: true, maxLength: 500 },
            ]} />
          </Card>
          <Card title={t("Pause, resume or remove")}>
            <div className="stack">
              {a.status === "active" ? <ActionButton endpoint={`${base}/pause`} label={t("Pause: no new claims")} variant="secondary" askReason successText={t("Paused. Their open claims went back to the others.")} /> : null}
              {a.status === "paused" ? <ActionButton endpoint={`${base}/resume`} label={t("Resume")} successText={t("Resumed.")} /> : null}
              {a.status !== "deactivated" ? <ActionButton endpoint={`${base}/deactivate`} label={t("Deactivate")} variant="danger" askReason reasonLabel={t("Why they are leaving")} successText={t("Asked. A second sponsor approves it under Waiting for you.")} /> : null}
            </div>
          </Card>
        </div>
        <Card title={t("Conflicts of interest ({n})", { n: conflicts.length })}>
          <p className="muted">{t("This approver never gets claims from these students. Approvers can also declare a conflict themselves on a claim.")}</p>
          {conflicts.length > 0 ? (
            <ul className="stack" style={{ listStyle: "none", padding: 0 }}>
              {conflicts.map((c) => (
                <li key={c.studentPersonId} className="row">
                  <span><strong>{c.name}</strong> · {c.reason} <span className="muted">({fmtDate(c.addedAt)})</span></span>
                  <ActionButton endpoint={`${base}/conflicts`} method="DELETE" body={{ studentPersonId: c.studentPersonId }} label={t("Remove")} variant="secondary" confirm={t("Remove this conflict?")} successText={t("Removed.")} />
                </li>
              ))}
            </ul>
          ) : null}
          <form method="get" className="stack">
            <TextField label={t("Find a student (student ID, email, mobile or claim reference)")} name="student" defaultValue={q} minLength={QUERY_MIN} />
            <div><Button type="submit" variant="secondary">{t("Search")}</Button></div>
          </form>
          {q && found.length === 0 ? <p className="muted">{t("No student found.")}</p> : null}
          <ul className="stack" style={{ listStyle: "none", padding: 0 }}>
            {found.map((h) => (
              <li key={h.personId} className="row">
                <span><strong>{h.name}</strong> <Badge>{h.why}</Badge></span>
                <ActionButton endpoint={`${base}/conflicts`} body={{ studentPersonId: h.personId }} label={t("Add conflict")} variant="secondary" askReason reasonLabel={t("What the conflict is")} successText={t("Added. Any open claims of theirs went to another approver.")} />
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </AppShell>
  );
}
