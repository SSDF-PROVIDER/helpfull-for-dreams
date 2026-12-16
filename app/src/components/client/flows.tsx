"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { t } from "@/i18n";
import { Alert, Button, CheckboxField, FileField, SelectField, TextAreaField, TextField } from "@/components/ui";
import { ApiForm } from "./api-form";
import { useApi } from "./api";
import { errorText } from "./messages";
import { MOBILE_PATTERN } from "@/lib/identity";

/** Moves keyboard and screen-reader focus to a message when it appears. */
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
    if (!r.ok) setError(errorText(r.data.error, r.data.message) + (r.data.details?.length ? " " + r.data.details.join(", ") + "." : ""));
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

// ---- student: sign up with the roll list, then confirm the code ----
/** The browser refuses a number that is not an Indian mobile (the server checks again with the same rule). */
const mobileRule = () => ({ pattern: MOBILE_PATTERN, title: t("10 digits starting with 6, 7, 8 or 9, for example 9876543210"), hint: t("10 digits starting with 6, 7, 8 or 9, for example 9876543210.") });

export function StudentSignup() {
  const router = useRouter();
  const call = useApi();
  const [signupToken, setSignupToken] = useState("");
  const [note, setNote] = useState<{ kind: "error" | "warning"; text: string; fallback?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const ref = useFocusOnChange(note);

  async function start(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault(); setBusy(true); setNote(null);
    const f = new FormData(e.currentTarget);
    const r = await call<{ status?: string; signupToken?: string; channels?: string[] }>("/api/auth/student/signup/start", { body: {
      studentId: f.get("studentId"), name: f.get("name"), passingYear: Number(f.get("passingYear")), secondSecret: f.get("secondSecret"),
      mobile: f.get("mobile"), email: f.get("email"), password: f.get("password") } });
    setBusy(false);
    if (!r.ok) setNote({ kind: "error", text: errorText(r.data.error, r.data.message) + (r.data.details?.length ? " " + r.data.details.join(", ") + "." : "") });
    else if (r.data.status === "otp_sent" && r.data.signupToken) setSignupToken(r.data.signupToken);
    else if (r.data.status === "already_registered") setNote({ kind: "warning", text: t("You already have an account. Please sign in, or use 'Forgot password'.") });
    else if (r.data.status === "rate_limited") setNote({ kind: "error", text: errorText("rate_limited") });
    else setNote({ kind: "warning", text: t("We could not match your details with the college list. Check them and try again. If you are new and not on the list yet, you can send your ID card or marksheet instead."), fallback: true });
  }
  async function verify(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault(); setBusy(true); setNote(null);
    const r = await call("/api/auth/student/signup/verify", { body: { signupToken, code: new FormData(e.currentTarget).get("code") } });
    setBusy(false);
    if (!r.ok) setNote({ kind: "error", text: errorText(r.data.error, r.data.message) });
    else { router.push("/student"); router.refresh(); }
  }

  return (
    <div className="stack">
      <div ref={ref} tabIndex={-1}>
        {note ? <Alert kind={note.kind} title={note.text}>{note.fallback ? <p><Link href="/student/signup/fallback">{t("Send my ID card or marksheet")}</Link></p> : null}</Alert> : null}
      </div>
      {!signupToken ? (
        <form method="post" onSubmit={start} className="stack">
          <TextField label={t("Student ID")} name="studentId" required autoComplete="off" maxLength={40} />
          <TextField label={t("Full name")} name="name" required autoComplete="name" />
          <TextField label={t("Passing year")} name="passingYear" type="number" inputMode="numeric" required hint={t("The year you finish, for example 2027.")} />
          <TextField label={t("Date of birth or admission number")} name="secondSecret" required autoComplete="off" hint={t("Whichever the college has on its list.")} />
          <TextField label={t("Mobile number")} name="mobile" type="tel" inputMode="tel" required autoComplete="tel" {...mobileRule()} />
          <TextField label={t("Email")} name="email" type="email" required autoComplete="email" hint={t("We send your code and all messages about your claims and payments here.")} />
          <TextField label={t("Choose a password")} name="password" type="password" required minLength={12} autoComplete="new-password" hint={t("At least 12 characters.")} />
          <Button type="submit" disabled={busy}>{busy ? t("Please wait...") : t("Send me a code")}</Button>
        </form>
      ) : (
        <form method="post" onSubmit={verify} className="stack">
          <Alert kind="success" title={t("We sent you a code.")} />
          <TextField label={t("6-digit code")} name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required />
          <Button type="submit" disabled={busy}>{busy ? t("Checking...") : t("Create my account")}</Button>
        </form>
      )}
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
    if (!r.ok) setNote({ kind: "error", text: errorText(r.data.error, r.data.message) + (r.data.details?.length ? " " + r.data.details.join(", ") + "." : "") });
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

// ---- student: sign up with a proof (camera or file) when not on the roll list ----
const PROOFS = () => [
  { value: "id_card", label: t("College ID card") }, { value: "marksheet", label: t("Marksheet") },
  { value: "fee_receipt", label: t("Fee receipt") }, { value: "bonafide", label: t("Bonafide certificate") },
];
export function FallbackSignup() {
  const [token, setToken] = useState("");
  const [done, setDone] = useState(false);
  const [note, setNote] = useState<{ kind: "error" | "success"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const ref = useFocusOnChange(note);
  useEffect(() => { const saved = localStorage.getItem("ssdf-application"); if (saved) setToken(saved); }, []);

  async function send(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault(); setBusy(true); setNote(null);
    const res = await fetch("/api/auth/student/fallback/start", { method: "POST", body: new FormData(e.currentTarget) });
    const data = (await res.json().catch(() => ({}))) as { status?: string; applicationToken?: string; error?: string; details?: string[] };
    setBusy(false);
    if (!res.ok) setNote({ kind: "error", text: errorText(data.error) + (data.details?.length ? " " + data.details.join(", ") + "." : "") });
    else if (data.status === "otp_sent" && data.applicationToken) { setToken(data.applicationToken); localStorage.setItem("ssdf-application", data.applicationToken); }
    else if (data.status === "not_available") setNote({ kind: "error", text: t("That student ID already has an account. Please sign in.") });
    else if (data.status === "already_submitted") setNote({ kind: "error", text: t("You already sent an application. Please check its progress.") });
    else setNote({ kind: "error", text: errorText("rate_limited") });
  }
  async function verify(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault(); setBusy(true); setNote(null);
    const res = await fetch("/api/auth/student/fallback/verify", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ applicationToken: token, code: new FormData(e.currentTarget).get("code") }) });
    setBusy(false);
    if (res.ok) setDone(true); else setNote({ kind: "error", text: errorText("invalid_code") });
  }

  if (done) return <Alert kind="success" title={t("Thank you. An admin will check your proof.")}><p>{t("You can check progress any time.")} <Link href="/student/signup/fallback#status">{t("Check my application")}</Link></p></Alert>;
  return (
    <div className="stack">
      <div ref={ref} tabIndex={-1}>{note ? <Alert kind={note.kind} title={note.text} /> : null}</div>
      {!token ? (
        <form method="post" onSubmit={send} className="stack">
          <TextField label={t("Student ID")} name="studentId" required autoComplete="off" maxLength={40} />
          <TextField label={t("Full name")} name="name" required autoComplete="name" />
          <TextField label={t("Passing year")} name="passingYear" type="number" inputMode="numeric" required />
          <TextField label={t("Mobile number")} name="mobile" type="tel" inputMode="tel" required autoComplete="tel" {...mobileRule()} />
          <TextField label={t("Email")} name="email" type="email" required autoComplete="email" hint={t("We send your code and all messages about your claims and payments here.")} />
          <TextField label={t("Choose a password")} name="password" type="password" required minLength={12} autoComplete="new-password" hint={t("At least 12 characters.")} />
          <SelectField label={t("What are you sending?")} name="proofType" options={PROOFS()} required />
          <FileField label={t("Photo or file of your proof")} name="file" required />
          <Button type="submit" disabled={busy}>{busy ? t("Sending...") : t("Send and get a code")}</Button>
        </form>
      ) : (
        <form method="post" onSubmit={verify} className="stack">
          <Alert kind="success" title={t("We sent a code to your email.")} />
          <TextField label={t("6-digit code")} name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required />
          <Button type="submit" disabled={busy}>{busy ? t("Checking...") : t("Confirm")}</Button>
        </form>
      )}
    </div>
  );
}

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
          <TextField label={t("Passing year")} name="passingYear" type="number" inputMode="numeric" required />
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
