"use client";
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { t } from "@/i18n";
import { Alert, Button, TextField } from "@/components/ui";
import { errorText } from "./messages";

/**
 * Sensitive actions need a fresh authenticator code (valid 10 minutes). When the server answers
 * "step_up_required" the app asks for the code in this dialog, then retries what the person was doing.
 */
type Ask = () => Promise<boolean>;
const Ctx = createContext<Ask>(async () => false);
export const useStepUp = () => useContext(Ctx);

export function StepUpProvider({ children }: { children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const resolver = useRef<((ok: boolean) => void) | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const ask = useCallback<Ask>(() => new Promise((resolve) => {
    resolver.current = resolve;
    setError("");
    dialog.current?.showModal();
  }), []);

  useEffect(() => {
    const d = dialog.current;
    const onClose = () => { resolver.current?.(false); resolver.current = null; };
    d?.addEventListener("close", onClose);
    return () => d?.removeEventListener("close", onClose);
  }, []);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true); setError("");
    const code = String(new FormData(e.currentTarget).get("code") ?? "");
    const res = await fetch("/api/auth/step-up", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ code }) });
    setBusy(false);
    if (res.ok) { const r = resolver.current; resolver.current = null; dialog.current?.close(); r?.(true); }
    else {
      const code = ((await res.json().catch(() => ({}))) as { error?: string }).error;
      setError(code && code !== "invalid_code" ? errorText(code) : t("That code is not correct. Wait for a new code in your authenticator app and try again."));
    }
  }

  return (
    <Ctx.Provider value={ask}>
      {children}
      <dialog ref={dialog} className="dialog" aria-labelledby="stepup-title">
        <form method="post" onSubmit={submit} className="stack">
          <h2 id="stepup-title">{t("Confirm it is you")}</h2>
          <p>{t("Enter the 6-digit code from your authenticator app. This keeps sensitive actions safe.")}</p>
          {error ? <Alert kind="error" title={error} /> : null}
          <TextField label={t("Authenticator code")} name="code" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required />
          <div className="row">
            <Button type="submit" disabled={busy}>{busy ? t("Checking...") : t("Confirm")}</Button>
            <Button variant="secondary" onClick={() => dialog.current?.close()}>{t("Cancel")}</Button>
          </div>
        </form>
      </dialog>
    </Ctx.Provider>
  );
}
