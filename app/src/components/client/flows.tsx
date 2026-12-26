"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { t } from "@/i18n";
import { Alert, Button, CheckboxField, FileField, SelectField, TextAreaField, TextField } from "@/components/ui";
import { ApiForm } from "./api-form";
import { useApi } from "./api";
import { cardProblemText, detailToFix, errorText } from "./messages";
import { UPLOAD_MAX_MB } from "@/lib/upload-limits";
import { MOBILE_PATTERN } from "@/lib/identity";
import { YEAR_CONFIRMED } from "@/lib/fallback-form";

/** Moves keyboard and screen-reader focus to a message when it appears. */
/** The passing year: a 4-digit text box, not type="number", so a mouse wheel over it cannot change the year unseen (#151). */
const yearRule = { inputMode: "numeric" as const, pattern: "[0-9]{4}", maxLength: 4, autoComplete: "off" };

function useFocusOnChange(dep: unknown) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => { if (dep) ref.current?.focus(); }, [dep]);
  return ref;
}

// ---- staff: set up an invited account (password, then authenticator) ----
export function AcceptInvite({ token }: { token: string }) {
  const router = useRouter();
  const call = useApi();
  const [setup, setSetup] = useState<{ secret: string; qr: string } | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const ref = useFocusOnChange(error);

  async function password(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault(); setBusy(true); setError("");
    const pw = String(new FormData(e.currentTarget).get("password"));
    const r = await call<{ secret: string; qr: string }>("/api/auth/staff/invite/accept", { body: { token, password: pw } });
    setBusy(false);
    if (!r.ok) setError(r.data.details?.length ? r.data.details.map(detailToFix).join(" ") : errorText(r.data.error, r.data.message));
    else setSetup({ secret: r.data.secret, qr: r.data.qr });
  }
  async function code(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault(); setBusy(true); setError("");
    const c = String(new FormData(e.currentTarget).get("code"));
    const r = await call("/api/auth/staff/invite/confirm", { body: { token, code: c } });
    setBusy(false);
    if (!r.ok) setError(errorText(r.data.error, r.data.message));
    else router.push("/staff/login?ready=1");
  }

  return (
    <div className="stack">
      <div ref={ref} tabIndex={-1}>{error ? <Alert kind="error" title={error} /> : null}</div>
      {!setup ? (
        <form method="post" onSubmit={password} className="stack">
          <h2>{t("Step 1 of 2: choose a password")}</h2>
          <TextField label={t("Password")} name="password" type="password" required minLength={12} autoComplete="new-password" hint={t("At least 12 characters. A few words together make a strong password.")} />
          <Button type="submit" disabled={busy}>{busy ? t("Please wait...") : t("Continue")}</Button>
        </form>
      ) : (
        <form method="post" onSubmit={code} className="stack">
          <h2>{t("Step 2 of 2: set up your authenticator app")}</h2>
          <ol>
            <li>{t("Install an authenticator app (for example Google Authenticator or Microsoft Authenticator).")}</li>
            <li>{t("Scan this picture with the app, or type the key below into it.")}</li>
            <li>{t("Enter the 6-digit code the app shows.")}</li>
          </ol>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={setup.qr} alt={t("QR code to scan with your authenticator app")} width={220} height={220} />
          <p>{t("Key to type in by hand:")} <span className="mono">{setup.secret}</span></p>
          <TextField label={t("Authenticator code")} name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required />
          <Button type="submit" disabled={busy}>{busy ? t("Checking...") : t("Finish setting up")}</Button>
        </form>
      )}
    </div>
  );
}

// ---- student: sign up with an ID card, then confirm the code ----
/** The browser refuses a number that is not an Indian mobile (the server checks again with the same rule). */
const mobileRule = () => ({ pattern: MOBILE_PATTERN, title: t("10 digits starting with 6, 7, 8 or 9, for example 9876543210"), hint: t("10 digits starting with 6, 7, 8 or 9, for example 9876543210.") });

/** Details and a photo of the ID card, then the code sent by email. The right code opens the account: nobody approves it first. */
export function StudentSignup() {
  const router = useRouter();
  const call = useApi();
  const [sent, setSent] = useState<{ token: string; email: string } | null>(null);
  const [note, setNote] = useState<{ kind: "error" | "warning"; text: string; list?: string[]; link?: { href: string; label: string } } | null>(null);
  const [busy, setBusy] = useState(false);
  // The card shows another batch end than the typed year: the student fixes the year or ticks that it is right (card-signup.ts).
  const [yearCheck, setYearCheck] = useState<{ typed: number; onCard: number[] } | null>(null);
  const ref = useFocusOnChange(note);

  async function start(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault(); setBusy(true); setNote(null);
    const f = new FormData(e.currentTarget);
    f.set("proofType", "id_card");
    const r = await call<{ status?: string; applicationToken?: string; problems?: string[]; typed?: number; onCard?: number[] | string }>("/api/auth/student/fallback/start", { form: f });
    setBusy(false);
    if (!r.ok) setNote(r.data.details?.length ? { kind: "error", text: t("Please change this and try again:"), list: r.data.details.map(detailToFix) } : { kind: "error", text: errorText(r.data.error, r.data.message) });
    else if (r.data.status === "otp_sent" && r.data.applicationToken) setSent({ token: r.data.applicationToken, email: String(f.get("email")) });
    else if (r.data.status === "check_id" && typeof r.data.onCard === "string") {
      setNote({ kind: "warning", text: t("Please check your student ID. The barcode on your ID card says {id}.", { id: r.data.onCard }),
        list: [t("Change the student ID to {id}, as on your card, then press the button again.", { id: r.data.onCard })] });
    }
    else if (r.data.status === "check_year" && r.data.typed && Array.isArray(r.data.onCard)) {
      const years = r.data.onCard;
      setYearCheck({ typed: r.data.typed, onCard: years });
      setNote({ kind: "warning", text: t("Please check your passing year. Your ID card shows a batch ending in {years}, but you typed {typed}.", { years: years.join(", "), typed: String(r.data.typed) }),
        list: [t("Your passing year cannot be changed later, and it decides how long you can make claims."), t("Fix the passing year, or tick the box under it to confirm it, then press the button again.")] });
    }
    else if (r.data.status === "card_refused") setNote({ kind: "error", text: t("We could not read this as your college ID card."), list: (r.data.problems ?? []).map(cardProblemText) });
    else if (r.data.status === "busy") setNote({ kind: "warning", text: t("Many students are signing up right now. Please try again in a minute.") });
    else if (r.data.status === "not_available") setNote({ kind: "warning", text: t("The student ID on this card already has an account. Please sign in, or use 'Forgot password'."),
      list: [t("If you did not make that account, someone may be using your ID. Email the fund's support address shown below. The fund has been told.")], link: { href: "/student/login", label: t("Sign in") } });
    else if (r.data.status === "already_submitted") setNote({ kind: "warning", text: t("An admin is already checking an application for that student ID."), link: { href: "/student/signup/fallback", label: t("Check my application") } });
    else setNote({ kind: "error", text: errorText("rate_limited") });
  }
  async function verify(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault(); setBusy(true); setNote(null);
    const r = await call<{ status?: string }>("/api/auth/student/fallback/verify", { body: { applicationToken: sent!.token, code: new FormData(e.currentTarget).get("code") } });
    setBusy(false);
    if (!r.ok) setNote({ kind: "error", text: errorText(r.data.error, r.data.message) });
    else { router.push("/student"); router.refresh(); }
  }

  return (
    <div className="stack">
      <div ref={ref} tabIndex={-1}>
        {note ? <Alert kind={note.kind} title={note.text}>{note.list ? <ul>{note.list.map((x) => <li key={x}>{x}</li>)}</ul> : null}{note.link ? <p><Link href={note.link.href}>{note.link.label}</Link></p> : null}</Alert> : null}
      </div>
      {/* Hidden, not removed, while the code is asked for: going back keeps what was typed and the chosen photo. */}
      <form method="post" onSubmit={start} className="stack" hidden={sent !== null}>
        <TextField label={t("Student ID")} name="studentId" required autoComplete="off" maxLength={40} hint={t("As in your ID card's barcode (the roll number printed under it).")} />
        <TextField label={t("Full name")} name="name" required autoComplete="name" maxLength={120} hint={t("As printed on your ID card.")} />
        <TextField label={t("Passing year")} name="passingYear" required {...yearRule} hint={t("The year you finish, for example 2027.")} />
        {yearCheck ? <CheckboxField name="yearConfirmed" value={YEAR_CONFIRMED} label={t("Yes, {typed} is my passing year, even though the card shows {years}.", { typed: String(yearCheck.typed), years: yearCheck.onCard.join(", ") })} /> : null}
        <FileField label={t("ID card: front")} name="file" required camera={false} accept="image/jpeg,image/png" hint={t("A sharp, straight photo of the whole card, with the barcode clear. JPEG or PNG, up to {mb} MB.", { mb: UPLOAD_MAX_MB })} />
        <FileField label={t("ID card: back")} name="back" required camera={false} accept="image/jpeg,image/png" hint={t("Only checked, never kept: it shows your address.")} />
        <TextField label={t("Mobile number")} name="mobile" type="tel" inputMode="tel" required autoComplete="tel" {...mobileRule()} />
        <TextField label={t("Email")} name="email" type="email" required autoComplete="email" hint={t("We send your code and all messages about your claims and payments here.")} />
        <TextField label={t("Choose a password")} name="password" type="password" required minLength={12} autoComplete="new-password" hint={t("At least 12 characters.")} />
        <Button type="submit" disabled={busy}>{busy ? t("Reading your ID card, this can take 20 seconds...") : t("Check my card and send a code")}</Button>
      </form>
      {sent ? (
        <form method="post" onSubmit={verify} className="stack">
          <Alert kind="success" title={t("We sent a code to {email}.", { email: sent.email })} />
          <TextField label={t("6-digit code")} name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required />
          <Button type="submit" disabled={busy}>{busy ? t("Checking...") : t("Create my account")}</Button>
          <Button variant="ghost" onClick={() => { setSent(null); setNote(null); }}>{t("Change my details or send a new code")}</Button>
        </form>
      ) : null}
    </div>
  );
}

// ---- student: forgot password ----
export function ForgotPassword() {
  const router = useRouter();
  const call = useApi();
  const [studentId, setStudentId] = useState("");
  const [note, setNote] = useState<{ kind: "error" | "info"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const ref = useFocusOnChange(note);

  async function start(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault(); setBusy(true); setNote(null);
    const id = String(new FormData(e.currentTarget).get("studentId"));
    await call("/api/auth/student/forgot/start", { body: { studentId: id } });
    setBusy(false); setStudentId(id);
    setNote({ kind: "info", text: t("If that ID has an account, we have sent a code to its email.") });
  }
  async function reset(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault(); setBusy(true); setNote(null);
    const f = new FormData(e.currentTarget);
    const r = await call("/api/auth/student/forgot/reset", { body: { studentId, code: f.get("code"), newPassword: f.get("newPassword") } });
    setBusy(false);
    if (!r.ok) setNote(r.data.details?.length ? { kind: "error", text: r.data.details.map(detailToFix).join(" ") } : { kind: "error", text: errorText(r.data.error, r.data.message) });
    else router.push("/student/login?reset=1");
  }

  return (
    <div className="stack">
      <div ref={ref} tabIndex={-1}>{note ? <Alert kind={note.kind} title={note.text} /> : null}</div>
      {!studentId ? (
        <form method="post" onSubmit={start} className="stack">
          <TextField label={t("Student ID")} name="studentId" required autoComplete="off" />
          <Button type="submit" disabled={busy}>{busy ? t("Please wait...") : t("Send me a code")}</Button>
        </form>
      ) : (
        <form method="post" onSubmit={reset} className="stack">
          <TextField label={t("6-digit code")} name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required />
          <TextField label={t("New password")} name="newPassword" type="password" required minLength={12} autoComplete="new-password" hint={t("At least 12 characters.")} />
          <Button type="submit" disabled={busy}>{busy ? t("Please wait...") : t("Set my new password")}</Button>
        </form>
      )}
    </div>
  );
}

// ---- student: an earlier application that an admin decides ----
const PROOFS = () => [
  { value: "id_card", label: t("College ID card") }, { value: "marksheet", label: t("Marksheet") },
  { value: "fee_receipt", label: t("Fee receipt") }, { value: "bonafide", label: t("Bonafide certificate") },
];
/** What happened to an application, and how to fix and resend a rejected one. */
export function ApplicationStatus() {
  const [token, setToken] = useState<string | null>(null);
  const [status, setStatus] = useState<{ status: string; attemptNo: number; rejectReason: string | null; canResubmit: boolean; resubmissionsLeft: number; message?: string } | null>(null);
  const [note, setNote] = useState<string>("");
  useEffect(() => { setToken(localStorage.getItem("ssdf-application")); }, []);
  useEffect(() => {
    if (!token) return;
    fetch("/api/auth/student/fallback/status", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ applicationToken: token }) }).then((r) => r.json()).then(setStatus).catch(() => setNote(t("Could not load your application.")));
  }, [token]);

  async function resend(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget); fd.set("applicationToken", token!);
    const res = await fetch("/api/auth/student/fallback/resubmit", { method: "POST", body: fd });
    const d = (await res.json().catch(() => ({}))) as { status?: string; message?: string; error?: string };
    setNote(res.ok ? t("Sent again. An admin will check it.") : d.message ?? errorText(d.error));
  }

  if (token === null) return <Alert kind="info" title={t("No application found on this phone.")} />;
  if (!status) return <p>{t("Loading")}...</p>;
  const labels: Record<string, string> = { otp_pending: t("Waiting for your code"), pending_review: t("Waiting for an admin to check it"), approved: t("Approved. You can now sign in."), rejected: t("Needs a change") };
  return (
    <div className="stack">
      <Alert kind={status.status === "approved" ? "success" : status.status === "rejected" ? "warning" : "info"} title={labels[status.status] ?? status.status}>
        {status.rejectReason ? <p>{t("Reason:")} {status.rejectReason}</p> : null}
        {status.message ? <p>{status.message}</p> : null}
      </Alert>
      {note ? <Alert kind="info" title={note} /> : null}
      {status.status === "approved" ? <p><Link className="btn" href="/student/login">{t("Sign in")}</Link></p> : null}
      {status.canResubmit ? (
        <form method="post" onSubmit={resend} className="stack">
          <h2>{t("Fix it and send again")}</h2>
          <p className="muted">{t("You can send again {n} more times.", { n: status.resubmissionsLeft })}</p>
          <TextField label={t("Full name")} name="name" required />
          <TextField label={t("Passing year")} name="passingYear" required {...yearRule} />
          <TextField label={t("Mobile number")} name="mobile" type="tel" inputMode="tel" required {...mobileRule()} />
          <TextField label={t("Choose a password")} name="password" type="password" required minLength={12} autoComplete="new-password" />
          <SelectField label={t("What are you sending?")} name="proofType" options={PROOFS()} required />
          <FileField label={t("Photo or file of your proof")} name="file" required />
          <Button type="submit">{t("Send again")}</Button>
        </form>
      ) : null}
    </div>
  );
}

// ---- report: "Not you?" ----
export function ReportChange({ token }: { token: string }) {
  const call = useApi();
  const [state, setState] = useState<"idle" | "busy" | "done" | "bad">("idle");
  async function report() {
    setState("busy");
    const r = await call("/api/account/contact/report", { body: { token } });
    setState(r.ok ? "done" : "bad");
  }
  if (state === "done") return <Alert kind="success" title={t("Thank you. We have stopped the change and signed your account out.")}><p>{t("To get back in, use 'Forgot password'. If this keeps happening, please tell the fund.")}</p></Alert>;
  return (
    <div className="stack">
      {state === "bad" ? <Alert kind="error" title={t("This link is not valid any more.")} /> : null}
      <Button variant="danger" onClick={report} disabled={state === "busy"}>{state === "busy" ? t("Please wait...") : t("Yes, stop this. It was not me.")}</Button>
    </div>
  );
}

export { ApiForm, CheckboxField, TextAreaField };
