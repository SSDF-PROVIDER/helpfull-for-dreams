import { UPLOAD, UPLOAD_MAX_MB } from "@/lib/upload-limits";
import type { ComponentProps, ReactNode } from "react";
import { useId } from "react";
import Link from "next/link";
import { t, tr } from "@/i18n";

/**
 * Base components. Each one is plain HTML with the right labels and roles, large tap targets
 * (see globals.css) and no colour-only meaning, so they meet WCAG 2.1 AA. Safe to use in server pages.
 */
const cx = (...c: (string | false | undefined)[]) => c.filter(Boolean).join(" ");

export function SkipLink() {
  return <a className="skip-link" href="#main">{t("Skip to the main content")}</a>;
}

type ButtonProps = ComponentProps<"button"> & { variant?: "primary" | "secondary" | "danger" | "ghost"; block?: boolean };
export function Button({ variant = "primary", block, className, type = "button", ...rest }: ButtonProps) {
  return <button type={type} className={cx("btn", variant !== "primary" && `btn-${variant}`, block && "btn-block", className)} {...rest} />;
}

export function LinkButton({ href, variant = "primary", block, children, ...rest }: { href: string; variant?: "primary" | "secondary" | "ghost"; block?: boolean; children: ReactNode } & Omit<ComponentProps<typeof Link>, "href">) {
  return <Link href={href} className={cx("btn", variant !== "primary" && `btn-${variant}`, block && "btn-block")} {...rest}>{children}</Link>;
}

interface FieldShellProps { label: string; hint?: string; error?: string; required?: boolean; id: string }
function FieldShell({ label, hint, error, required, id, children }: FieldShellProps & { children: ReactNode }) {
  return (
    <div className="field">
      <label htmlFor={id}>
        {label}
        {required ? <><span aria-hidden="true"> *</span><span className="sr-only"> {t("(required)")}</span></> : null}
      </label>
      {hint ? <p className="hint" id={`${id}-hint`}>{hint}</p> : null}
      {children}
      {error ? <p className="error-text" id={`${id}-error`}>{error}</p> : null}
    </div>
  );
}
const describedBy = (id: string, hint?: string, error?: string) => [hint ? `${id}-hint` : "", error ? `${id}-error` : ""].filter(Boolean).join(" ") || undefined;

export type TextFieldProps = { label: string; name: string; hint?: string; error?: string } & Omit<ComponentProps<"input">, "name" | "id">;
export function TextField({ label, name, hint, error, required, type = "text", className, ...rest }: TextFieldProps) {
  const id = useId();
  return (
    <FieldShell id={id} label={label} hint={hint} error={error} required={required}>
      <input id={id} name={name} type={type} required={required} className={cx("input", className)} aria-invalid={error ? true : undefined} aria-describedby={describedBy(id, hint, error)} {...rest} />
    </FieldShell>
  );
}

export function TextAreaField({ label, name, hint, error, required, className, ...rest }: { label: string; name: string; hint?: string; error?: string } & Omit<ComponentProps<"textarea">, "name" | "id">) {
  const id = useId();
  return (
    <FieldShell id={id} label={label} hint={hint} error={error} required={required}>
      <textarea id={id} name={name} required={required} className={cx("input", className)} aria-invalid={error ? true : undefined} aria-describedby={describedBy(id, hint, error)} {...rest} />
    </FieldShell>
  );
}

export function SelectField({ label, name, options, hint, error, required, className, ...rest }: { label: string; name: string; options: { value: string; label: string }[]; hint?: string; error?: string } & Omit<ComponentProps<"select">, "name" | "id">) {
  const id = useId();
  return (
    <FieldShell id={id} label={label} hint={hint} error={error} required={required}>
      <select id={id} name={name} required={required} className={cx("input", className)} aria-invalid={error ? true : undefined} aria-describedby={describedBy(id, hint, error)} {...rest}>
        {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </select>
    </FieldShell>
  );
}

export function CheckboxField({ label, name, hint, ...rest }: { label: string; name: string; hint?: string } & Omit<ComponentProps<"input">, "name" | "id" | "type">) {
  const id = useId();
  return (
    <div className="check">
      <input id={id} name={name} type="checkbox" aria-describedby={hint ? `${id}-hint` : undefined} {...rest} />
      <div><label htmlFor={id}>{label}</label>{hint ? <p className="hint" id={`${id}-hint`}>{hint}</p> : null}</div>
    </div>
  );
}

/** Choose a file or, on a phone, take a photo with the camera (capture="environment" opens the rear camera). */
export function FileField({ label, name, hint, error, required, camera = true, accept = UPLOAD.mimeTypes.join(",") }: { label: string; name: string; hint?: string; error?: string; required?: boolean; camera?: boolean; accept?: string }) {
  const id = useId();
  const shownHint = hint ?? t("A photo or a PDF, up to {mb} MB.", { mb: UPLOAD_MAX_MB });
  return (
    <FieldShell id={id} label={label} hint={shownHint} error={error} required={required}>
      <input id={id} name={name} type="file" accept={accept} capture={camera ? "environment" : undefined} required={required} className="input" aria-invalid={error ? true : undefined} aria-describedby={describedBy(id, shownHint, error)} />
    </FieldShell>
  );
}

type AlertKind = "info" | "success" | "warning" | "error";
const ALERT_PREFIX: Record<AlertKind, string> = { info: tr("Note"), success: tr("Done"), warning: tr("Warning"), error: tr("Problem") };
/** Errors are announced at once (role=alert); other messages politely (role=status). A word as well as a colour says which kind. */
export function Alert({ kind = "info", title, children }: { kind?: AlertKind; title?: string; children?: ReactNode }) {
  return (
    <div className={`alert alert-${kind}`} role={kind === "error" ? "alert" : "status"}>
      <p><strong><span className="sr-only">{t(ALERT_PREFIX[kind])}: </span>{title}</strong></p>
      {children ? <div>{children}</div> : null}
    </div>
  );
}

export function Badge({ tone = "neutral", children }: { tone?: "neutral" | "ok" | "warn" | "danger" | "info"; children: ReactNode }) {
  return <span className={`badge badge-${tone}`}>{children}</span>;
}

export function Card({ title, children, as: Tag = "section" }: { title?: string; children: ReactNode; as?: "section" | "div" | "article" }) {
  return <Tag className="card">{title ? <h2>{title}</h2> : null}{children}</Tag>;
}

export function Stat({ value, label, href }: { value: ReactNode; label: string; href?: string }) {
  const inner = <><div className="stat">{value}</div><div className="stat-label">{label}</div></>;
  return <div className="card">{href ? <Link href={href} style={{ textDecoration: "none", color: "inherit" }}>{inner}</Link> : inner}</div>;
}

export function PageHeader({ title, subtitle }: { title: string; subtitle?: string }) {
  return <div className="page-header"><h1>{title}</h1>{subtitle ? <p>{subtitle}</p> : null}</div>;
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return <div className="card"><p><strong>{title}</strong></p>{children ? <div className="muted">{children}</div> : null}</div>;
}

export interface Column<T> { header: string; cell: (row: T) => ReactNode }
/** A real table on wide screens; on a phone each row stacks into a card with the column name beside each value. */
export function DataTable<T>({ caption, columns, rows, rowKey, empty }: { caption: string; columns: Column<T>[]; rows: T[]; rowKey: (row: T) => string; empty?: string }) {
  if (rows.length === 0) return <EmptyState title={empty ?? t("Nothing to show.")} />;
  return (
    <div className="table-wrap" tabIndex={0} role="region" aria-label={caption}>
      <table className="table">
        <caption className="sr-only">{caption}</caption>
        <thead><tr>{columns.map((c) => <th key={c.header} scope="col">{c.header}</th>)}</tr></thead>
        <tbody>{rows.map((r) => <tr key={rowKey(r)}>{columns.map((c) => <td key={c.header} data-label={c.header}>{c.cell(r)}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

export function Spinner({ label = t("Loading") }: { label?: string }) {
  return <span role="status"><span className="spinner" aria-hidden="true" /><span className="sr-only">{label}</span></span>;
}

export const fmtDate = (d: Date | string | null | undefined): string =>
  d ? new Date(d).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", dateStyle: "medium", timeStyle: "short" }) : "-";
