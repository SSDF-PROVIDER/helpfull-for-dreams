"use client";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { t } from "@/i18n";
import { Alert, Button, SelectField, TextField } from "@/components/ui";
import { useApi } from "./api";
import { errorText } from "./messages";
import { useStepUp } from "./step-up";
import { toast } from "./toast";

// ---- roll list: choose the college CSV, preview, then confirm ----
interface Report { total: number; valid: number; newStudents: number; unchanged: number; notInFile: number; withoutSecondSecret: number; needsReason: boolean;
  changed: { line: number; id: string; fields: string[] }[]; unmatched: { line: number; id: string; message: string }[] }

export function RollListImporter() {
  const router = useRouter();
  const call = useApi();
  const [preview, setPreview] = useState<{ batchId: string; report: Report } | null>(null);
  const [note, setNote] = useState<{ kind: "error" | "success"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const msg = useRef<HTMLDivElement>(null);
  useEffect(() => { if (note) msg.current?.focus(); }, [note]);

  async function choose(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setBusy(true); setNote(null); setPreview(null);
    const r = await call<{ batchId: string; report: Report; message?: string }>("/api/admin/rolllist/preview", { raw: await file.text() });
    setBusy(false);
    if (!r.ok) setNote({ kind: "error", text: errorText(r.data.error, r.data.message) });
    else setPreview({ batchId: r.data.batchId, report: r.data.report });
  }
  async function confirm(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault(); setBusy(true); setNote(null);
    const reason = String(new FormData(e.currentTarget).get("reason") ?? "").trim();
    const r = await call<{ created: number; updated: number; unchanged: number }>("/api/admin/rolllist/confirm", { body: { batchId: preview!.batchId, ...(reason ? { reason } : {}) } });
    setBusy(false);
    if (!r.ok) setNote({ kind: "error", text: errorText(r.data.error, r.data.message) });
    else { setNote({ kind: "success", text: t("Done: {created} new, {updated} updated, {unchanged} unchanged.", { created: r.data.created, updated: r.data.updated, unchanged: r.data.unchanged }) }); setPreview(null); router.refresh(); }
  }

  const rep = preview?.report;
  return (
    <div className="stack">
      <div ref={msg} tabIndex={-1}>{note ? <Alert kind={note.kind} title={note.text} /> : null}</div>
      <div className="field">
        <label htmlFor="rolllist-file">{t("College roll list (CSV file)")}</label>
        <p className="hint" id="rolllist-hint">{t("Columns: student_id, name, passing_year, and the date of birth or admission number. Mobile and email are optional.")}</p>
        <input id="rolllist-file" type="file" accept=".csv,text/csv" className="input" aria-describedby="rolllist-hint" onChange={choose} disabled={busy} />
      </div>
      {rep ? (
        <div className="stack">
          <h2>{t("Preview (nothing is saved yet)")}</h2>
          <ul>
            <li>{t("{n} rows in the file, {valid} can be used.", { n: rep.total, valid: rep.valid })}</li>
            <li>{t("{n} new students.", { n: rep.newStudents })}</li>
            <li>{t("{n} students changed.", { n: rep.changed.length })}</li>
            <li>{t("{n} unchanged.", { n: rep.unchanged })}</li>
            <li>{t("{n} students already on the list are not in this file (they are left as they are).", { n: rep.notInFile })}</li>
            <li>{t("{n} rows have no date of birth or admission number, so those students must use the proof upload to sign up.", { n: rep.withoutSecondSecret })}</li>
          </ul>
          {rep.unmatched.length > 0 ? (
            <Alert kind="warning" title={t("{n} rows cannot be used and will be skipped:", { n: rep.unmatched.length })}>
              <ul>{rep.unmatched.map((u) => <li key={u.line}>{t("Line {line} ({id}): {message}", { line: u.line, id: u.id, message: u.message })}</li>)}</ul>
            </Alert>
          ) : null}
          {rep.changed.length > 0 ? (
            <details><summary>{t("See what changed")}</summary>
              <ul>{rep.changed.map((c) => <li key={c.line}>{t("Line {line} ({id}): {fields}", { line: c.line, id: c.id, fields: c.fields.join(", ") })}</li>)}</ul></details>
          ) : null}
          <form method="post" onSubmit={confirm} className="stack">
            {rep.needsReason ? <TextField label={t("Why are passing years changing?")} name="reason" required hint={t("For example: year back for backlogs. This is kept in the audit log.")} /> : null}
            <div className="row"><Button type="submit" disabled={busy || rep.valid === 0}>{busy ? t("Please wait...") : t("Save this roll list")}</Button>
              <Button variant="secondary" onClick={() => setPreview(null)}>{t("Cancel")}</Button></div>
          </form>
        </div>
      ) : null}
    </div>
  );
}

// ---- graduation review: decide for each student, then send all together ----
export interface ReviewRow { personId: string; studentId: string | null; name: string | null; passingYear: number; decision: "graduate" | "keep_active" | null; reason: string | null }

export function GraduationReview({ items }: { items: ReviewRow[] }) {
  const router = useRouter();
  const call = useApi();
  const [state, setState] = useState<Record<string, { decision: string; reason: string }>>(() => Object.fromEntries(items.map((i) => [i.personId, { decision: i.decision ?? "", reason: i.reason ?? "" }])));
  const [note, setNote] = useState<{ kind: "error" | "success"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const msg = useRef<HTMLDivElement>(null);
  useEffect(() => { if (note) msg.current?.focus(); }, [note]);

  async function save() {
    const decisions = items.filter((i) => state[i.personId]!.decision && (state[i.personId]!.decision !== (i.decision ?? "") || state[i.personId]!.reason !== (i.reason ?? "")))
      .map((i) => ({ personId: i.personId, decision: state[i.personId]!.decision, ...(state[i.personId]!.decision === "keep_active" ? { reason: state[i.personId]!.reason } : {}) }));
    if (decisions.length === 0) { setNote({ kind: "error", text: t("You have not changed anything.") }); return; }
    setBusy(true); setNote(null);
    const r = await call<{ graduate: number; keepActive: number }>("/api/admin/graduation/decide", { body: { decisions } });
    setBusy(false);
    if (!r.ok) setNote({ kind: "error", text: errorText(r.data.error, r.data.message) });
    else { setNote({ kind: "success", text: t("Saved: {g} will graduate, {k} kept active.", { g: r.data.graduate, k: r.data.keepActive }) }); router.refresh(); }
  }

  return (
    <div className="stack">
      <div ref={msg} tabIndex={-1}>{note ? <Alert kind={note.kind} title={note.text} /> : null}</div>
      <div className="table-wrap" tabIndex={0} role="region" aria-label={t("Students due to graduate")}>
        <table className="table">
          <caption className="sr-only">{t("Students due to graduate")}</caption>
          <thead><tr><th scope="col">{t("Student")}</th><th scope="col">{t("Passing year")}</th><th scope="col">{t("Decision")}</th><th scope="col">{t("Reason (needed to keep active)")}</th></tr></thead>
          <tbody>
            {items.map((i) => {
              const s = state[i.personId]!;
              return (
                <tr key={i.personId}>
                  <td data-label={t("Student")}>{i.name ?? "?"}<br /><span className="muted mono">{i.studentId ?? ""}</span></td>
                  <td data-label={t("Passing year")}>{i.passingYear}</td>
                  <td data-label={t("Decision")}>
                    <SelectField label={t("Decision for {name}", { name: i.name ?? i.studentId ?? "" })} name={`d-${i.personId}`} value={s.decision} onChange={(e) => setState({ ...state, [i.personId]: { ...s, decision: e.target.value } })}
                      options={[{ value: "", label: t("Graduates automatically") }, { value: "graduate", label: t("Graduate (confirmed)") }, { value: "keep_active", label: t("Keep active") }]} />
                  </td>
                  <td data-label={t("Reason (needed to keep active)")}>
                    {s.decision === "keep_active" ? <TextField label={t("Reason for {name}", { name: i.name ?? i.studentId ?? "" })} name={`r-${i.personId}`} value={s.reason} maxLength={500} onChange={(e) => setState({ ...state, [i.personId]: { ...s, reason: e.target.value } })} required /> : "-"}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div><Button onClick={save} disabled={busy}>{busy ? t("Please wait...") : t("Save decisions")}</Button></div>
    </div>
  );
}

// ---- a sign-up proof: shown only while it waits for review; asks for a fresh code when needed ----
/** Shows a proof picture or PDF on request: a fallback sign-up proof by default, or any proof `url` (for example a passbook photo). */
export function ProofImage({ id, url, own }: { id?: string; url?: string; /** The student looking at their own picture: words for them, not for staff. */ own?: { show: string; alt: string } }) {
  const askStepUp = useStepUp();
  const [src, setSrc] = useState<{ url: string; pdf: boolean } | null>(null);
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => () => { if (src) URL.revokeObjectURL(src.url); }, [src]);

  async function load() {
    setBusy(true); setErr("");
    // fetch directly so we can read the picture; when a fresh authenticator code is needed, ask for it and try again
    const get = () => fetch(url ?? `/api/admin/fallback/${id}/image`);
    let res = await get();
    if (res.status === 403 && (await res.clone().json().catch(() => ({}))).error === "step_up_required" && (await askStepUp())) res = await get();
    setBusy(false);
    if (!res.ok) { setErr(own ? t("The picture cannot be shown right now. Please try again.") : t("The proof cannot be shown (it may already be decided).")); return; }
    const blob = await res.blob();
    setSrc({ url: URL.createObjectURL(blob), pdf: blob.type === "application/pdf" });
  }

  if (src) return src.pdf
    ? <p><a href={src.url} target="_blank" rel="noreferrer">{t("Open the PDF in a new tab")}</a></p>
    // eslint-disable-next-line @next/next/no-img-element
    : <img src={src.url} alt={own?.alt ?? t("Proof uploaded by the student")} onError={() => { setSrc(null); setErr(own ? t("This picture could not be displayed.") : t("This file could not be displayed. Ask the student to send a clearer photo, or reject it.")); }} style={{ maxWidth: "100%", maxHeight: "28rem", border: "1px solid var(--field-border)", borderRadius: 8 }} />;
  return <div className="stack">{err ? <Alert kind="error" title={err} /> : null}<Button variant="secondary" onClick={load} disabled={busy}>{busy ? t("Please wait...") : own?.show ?? t("Show the proof")}</Button></div>;
}

// ---- approve a request that waits for you, and show the invite link when it creates a new person ----
export function ApproveRequest({ id, kind }: { id: string; kind: string }) {
  const router = useRouter();
  const call = useApi();
  const [state, setState] = useState<{ kind: "idle" | "busy" | "error" | "done"; text?: string; link?: string; emailed?: boolean }>({ kind: "idle" });
  async function approve() {
    setState({ kind: "busy" });
    const r = await call<{ link?: string; emailed?: boolean; version?: number }>(`/api/approvals/${id}/approve`, { body: {} });
    if (!r.ok) { setState({ kind: "error", text: errorText(r.data.error, r.data.message) }); return; }
    setState({ kind: "done", link: r.data.link, emailed: r.data.emailed, text: t("Approved.") });
    toast(t("Approved."));
    if (!r.data.link) router.refresh();
  }
  return (
    <div className="stack">
      {state.kind === "error" ? <Alert kind="error" title={state.text} /> : null}
      {state.kind === "done" ? (
        <Alert kind="success" title={state.text}>
          {state.link ? (
            <div className="stack">
              <p>{state.emailed ? t("The invite was also emailed to them.") : t("The invite could not be emailed. Give them this link yourself (it works once and expires in 3 days):")}</p>
              <p className="mono">{state.link}</p>
              <Button variant="secondary" onClick={() => { void navigator.clipboard?.writeText(state.link!); }}>{t("Copy the link")}</Button>
            </div>
          ) : null}
        </Alert>
      ) : (
        <div className="row">
          <Button onClick={approve} disabled={state.kind === "busy"}>{state.kind === "busy" ? t("Please wait...") : t("Approve")}</Button>
        </div>
      )}
      <span className="sr-only">{kind}</span>
    </div>
  );
}

// ---- audit: check that nothing in the log was changed ----
export function VerifyChain() {
  const call = useApi();
  const [res, setRes] = useState<{ ok: boolean; count?: number; brokenAtSeq?: number; reason?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  async function check() { setBusy(true); const r = await call<{ ok: boolean; count?: number; brokenAtSeq?: number; reason?: string }>("/api/audit/verify", { method: "GET" }); setBusy(false); setRes(r.data as never); }
  return (
    <div className="stack">
      <Button variant="secondary" onClick={check} disabled={busy}>{busy ? t("Checking...") : t("Check the log is intact")}</Button>
      {res ? (res.ok
        ? <Alert kind="success" title={t("The log is intact: {n} entries checked.", { n: res.count ?? 0 })} />
        : <Alert kind="error" title={t("The log has been tampered with at entry {n} ({why}).", { n: res.brokenAtSeq ?? 0, why: res.reason ?? "" })} />) : null}
    </div>
  );
}
