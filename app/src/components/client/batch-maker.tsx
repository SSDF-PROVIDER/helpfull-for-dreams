"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { t } from "@/i18n";
import { formatRupees } from "@/lib/money";
import { Alert, Button, SelectField, TextField } from "@/components/ui";
import { useApi } from "./api";
import { DownloadButton } from "./download-button";
import { errorText } from "./messages";
import { toast } from "./toast";

export interface BatchCandidate { claimId: string; ref: string; amountPaise: number; emergency: boolean; last4: string }

/**
 * Pick ready-to-pay claims and make one bank batch file of them (all or nothing), to upload in net banking.
 * The file holds full account numbers, so it is downloaded with a fresh authenticator code.
 */
export function BatchMaker({ claims, modes, formats }: { claims: BatchCandidate[]; modes: readonly string[]; formats: { id: string; description: string }[] }) {
  const router = useRouter();
  const call = useApi();
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [state, setState] = useState<{ kind: "idle" | "busy" | "error" | "done"; text?: string; batchId?: string; ref?: string }>({ kind: "idle" });
  const total = claims.filter((c) => picked.has(c.claimId)).reduce((s, c) => s + c.amountPaise, 0);
  const toggle = (id: string) => setPicked((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });

  async function make(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (picked.size === 0) return setState({ kind: "error", text: t("Choose at least one claim.") });
    const fd = new FormData(e.currentTarget);
    setState({ kind: "busy" });
    const r = await call<{ batchId: string; ref: string; items: number; totalPaise: number }>("/api/money/batches", {
      body: { claimIds: [...picked], mode: fd.get("mode"), fromAccount: String(fd.get("fromAccount") ?? "").trim(), format: fd.get("format") || undefined },
    });
    if (!r.ok) return setState({ kind: "error", text: errorText(r.data.error, r.data.message) });
    setState({ kind: "done", batchId: r.data.batchId, ref: r.data.ref, text: t("Batch {ref} made: {n} claims, {amount}.", { ref: r.data.ref, n: r.data.items, amount: formatRupees(r.data.totalPaise) }) });
    toast(t("Batch made."));
    setPicked(new Set());
    router.refresh();
  }

  return (
    <form method="post" onSubmit={make} className="stack">
      {state.kind === "error" ? <Alert kind="error" title={state.text} /> : null}
      {state.kind === "done" ? (
        <Alert kind="success" title={state.text}>
          <p>{t("Download the file and upload it in net banking. Record each payment once the bank has paid it.")}</p>
          <DownloadButton href={`/api/money/batches/${state.batchId}/file`} label={t("Download {ref}", { ref: state.ref ?? "" })} variant="primary" />
        </Alert>
      ) : null}
      {claims.length === 0 ? <p className="muted">{t("No claim can go in a batch right now.")}</p> : <>
      <fieldset className="stack" style={{ border: 0, padding: 0, margin: 0 }}>
        <legend className="sr-only">{t("Claims to put in the batch")}</legend>
        {claims.map((c) => (
          <div className="check" key={c.claimId}>
            <input id={`b-${c.claimId}`} type="checkbox" checked={picked.has(c.claimId)} onChange={() => toggle(c.claimId)} />
            <label htmlFor={`b-${c.claimId}`}><strong>{c.ref}</strong> · {formatRupees(c.amountPaise)} · ••••{c.last4}{c.emergency ? ` · ${t("Emergency")}` : ""}</label>
          </div>
        ))}
      </fieldset>
      <p><strong>{t("{n} chosen, {amount} in all", { n: picked.size, amount: formatRupees(total) })}</strong></p>
      <SelectField label={t("Transfer mode")} name="mode" options={modes.map((m) => ({ value: m, label: m.toUpperCase() }))} required />
      {formats.length > 1 ? <SelectField label={t("File layout")} name="format" options={formats.map((f) => ({ value: f.id, label: f.description }))} /> : null}
      <TextField label={t("Paid from (the fund's account)")} name="fromAccount" required minLength={2} maxLength={60} hint={t("For example the bank and the last 4 digits of the fund's account.")} />
      <div><Button type="submit" disabled={state.kind === "busy"}>{state.kind === "busy" ? t("Please wait...") : t("Make the batch file")}</Button></div>
      </>}
    </form>
  );
}
