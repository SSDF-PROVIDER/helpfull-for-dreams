"use client";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { t } from "@/i18n";
import { Alert, Button, CheckboxField, FileField, SelectField, TextAreaField, TextField } from "@/components/ui";
import { useApi } from "./api";
import { InviteLink } from "./invite-link";
import { errorText } from "./messages";
import { toast } from "./toast";

export interface FieldDef {
  name: string; label: string; type?: "text" | "email" | "password" | "number" | "tel" | "select" | "textarea" | "checkbox" | "hidden" | "date" | "file";
  hint?: string; required?: boolean; autoComplete?: string; inputMode?: "numeric" | "decimal" | "text" | "tel" | "email"; pattern?: string;
  maxLength?: number; minLength?: number; options?: { value: string; label: string }[]; defaultValue?: string; value?: string;
  /** For number fields: the smallest step the browser accepts, for example "0.01" for rupees and paise. */
  step?: string;
  /** Send the field even when it is empty, so a person can clear an optional value that was filled in. */
  sendEmpty?: boolean;
  /** Send the value as a number (for a select whose options are numbers). */
  numeric?: boolean;
  /** Send "true"/"false" as a JSON boolean (for a hidden field such as nameMatches). */
  bool?: boolean;
  /** The person types rupees; the server gets paise (a whole number). */
  rupees?: boolean;
  /** For number fields: the smallest value the browser accepts (a rupees field defaults to 0.01). */
  min?: string;
  /** For file fields: the types accepted, for example ".csv,text/csv". */
  accept?: string;
}

/**
 * A form that sends JSON to an endpoint. Shows what went wrong in plain words, moves focus to the message,
 * asks for a fresh authenticator code when the server needs one, and then refreshes the page or goes on.
 */
export function ApiForm({ endpoint, fields, submitLabel, method = "POST", success, then = "refresh", redirectTo, reset = true, confirm, variant = "primary", nest, refreshOnError, notDone, inviteSuccess }: {
  endpoint: string; fields: FieldDef[]; submitLabel: string; method?: string; success?: string; then?: "refresh" | "redirect" | "none";
  redirectTo?: string; reset?: boolean; confirm?: string; variant?: "primary" | "danger" | "secondary";
  /** Moves the named fields into a nested object, for example {changes: ["passingYear", "status"]} sends {changes: {...}, ...rest}. */
  nest?: Record<string, string[]>;
  /** Error codes that mean the page itself is out of date (for example the wording changed): show the message, then reload what the page shows. */
  refreshOnError?: string[];
  /** A 2xx answer whose `status` means nothing was done (for example "rate_limited"): show this text as a problem instead of `success`. */
  notDone?: Record<string, string>;
  /** When the answer carries an invite (`link`, `emailed`), show it with this title instead of `success`. */
  inviteSuccess?: string;
}) {
  const router = useRouter();
  const call = useApi();
  const msg = useRef<HTMLDivElement>(null);
  const [state, setState] = useState<{ kind: "idle" | "busy" | "error" | "done"; text?: string; problems?: string[]; invite?: { link: string; emailed: boolean } }>({ kind: "idle" });

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    if (confirm && !window.confirm(confirm)) return;
    const fd = new FormData(form);
    const body: Record<string, unknown> = {};
    const multipart = fields.some((f) => f.type === "file");
    for (const f of fields) {
      if (f.type === "file") continue;
      if (f.type === "checkbox") body[f.name] = fd.get(f.name) === "on";
      else {
        const raw = f.value ?? String(fd.get(f.name) ?? "");
        if (raw === "" && !f.required && !f.sendEmpty) continue;
        // An empty field sent on purpose stays empty ("none"), whatever its type.
        body[f.name] = raw === "" ? "" : f.bool ? raw === "true" : f.rupees ? Math.round(Number(raw) * 100) : f.type === "number" || f.numeric ? Number(raw) : raw;
      }
    }
    for (const [group, names] of Object.entries(nest ?? {})) {
      const inner: Record<string, unknown> = {};
      for (const n of names) if (n in body) { inner[n] = body[n]; delete body[n]; }
      body[group] = inner;
    }
    setState({ kind: "busy" });
    let form_: FormData | undefined;
    if (multipart) {
      form_ = new FormData();
      for (const [k, v] of Object.entries(body)) form_.set(k, String(v));
      for (const f of fields.filter((x) => x.type === "file")) {
        const file = fd.get(f.name);
        if (file instanceof File && file.size > 0) form_.set(f.name, file);
        else if (f.required) { setState({ kind: "error", text: t("Choose a file first.") }); setTimeout(() => msg.current?.focus(), 0); return; }
      }
    }
    const r = await call(endpoint, multipart ? { method, form: form_ } : { method, body });
    if (!r.ok) {
      setState({ kind: "error", text: errorText(r.data.error, r.data.message), problems: r.data.problems ?? r.data.details });
      setTimeout(() => msg.current?.focus(), 0);
      if (r.data.error && refreshOnError?.includes(r.data.error)) router.refresh();
      return;
    }
    const status = (r.data as { status?: unknown }).status;
    if (notDone && typeof status === "string" && notDone[status]) {
      setState({ kind: "error", text: notDone[status] });
      setTimeout(() => msg.current?.focus(), 0);
      return;
    }
    const { link, emailed } = r.data as { link?: unknown; emailed?: unknown };
    const invite = inviteSuccess && typeof link === "string" ? { link, emailed: emailed === true } : undefined;
    const text = invite ? inviteSuccess : success;
    setState({ kind: "done", text, invite });
    if (text) toast(text);
    if (reset) form.reset();
    setTimeout(() => msg.current?.focus(), 0);
    if (then === "redirect" && redirectTo) router.push(redirectTo);
    else if (then === "refresh") router.refresh();
  }

  return (
    <form method="post" onSubmit={submit} className="stack" noValidate={false}>
      <div ref={msg} tabIndex={-1} aria-live="polite">
        {state.kind === "error" ? <Alert kind="error" title={state.text}>{state.problems?.length ? <ul>{state.problems.map((p) => <li key={p}>{p}</li>)}</ul> : null}</Alert> : null}
        {state.kind === "done" && state.text ? <Alert kind="success" title={state.text}>{state.invite ? <InviteLink {...state.invite} /> : null}</Alert> : null}
      </div>
      {fields.map((f) => {
        if (f.type === "hidden") return <input key={f.name} type="hidden" name={f.name} defaultValue={f.value ?? f.defaultValue} />;
        if (f.type === "select") return <SelectField key={f.name} label={f.label} name={f.name} options={f.options ?? []} hint={f.hint} required={f.required} defaultValue={f.defaultValue} />;
        if (f.type === "textarea") return <TextAreaField key={f.name} label={f.label} name={f.name} hint={f.hint} required={f.required} maxLength={f.maxLength} defaultValue={f.defaultValue} />;
        if (f.type === "file") return <FileField key={f.name} label={f.label} name={f.name} hint={f.hint} required={f.required} camera={false} accept={f.accept} />;
        if (f.type === "checkbox") return <CheckboxField key={f.name} label={f.label} name={f.name} hint={f.hint} defaultChecked={f.defaultValue === "on"} />;
        return <TextField key={f.name} label={f.label} name={f.name} type={f.type ?? "text"} step={f.step ?? (f.rupees ? "0.01" : undefined)} min={f.min ?? (f.rupees ? "0.01" : undefined)} hint={f.hint} required={f.required} autoComplete={f.autoComplete} inputMode={f.inputMode} pattern={f.pattern} maxLength={f.maxLength} minLength={f.minLength} defaultValue={f.defaultValue} />;
      })}
      <div><Button type="submit" variant={variant} disabled={state.kind === "busy"}>{state.kind === "busy" ? t("Please wait...") : submitLabel}</Button></div>
    </form>
  );
}
