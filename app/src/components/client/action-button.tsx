"use client";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { t } from "@/i18n";
import { Alert, Button } from "@/components/ui";
import { useApi } from "./api";
import { errorText } from "./messages";
import { toast } from "./toast";

/** One click to send a request (approve, reject, sign out, ...). Optionally asks for a reason first. Shows the answer in words. */
export function ActionButton({ endpoint, label, body, variant = "primary", confirm, askReason, reasonLabel, reasonField = "reason", method = "POST", successText, then = "refresh", redirectTo }: {
  endpoint: string; label: string; body?: Record<string, unknown>; variant?: "primary" | "secondary" | "danger" | "ghost"; confirm?: string;
  askReason?: boolean; reasonLabel?: string; /** The name the reason is sent as (some routes call it "note"). */ reasonField?: string; method?: "POST" | "DELETE"; successText?: string; then?: "refresh" | "redirect" | "none"; redirectTo?: string;
}) {
  const router = useRouter();
  const call = useApi();
  const reason = useRef<HTMLInputElement>(null);
  const [asking, setAsking] = useState(false);
  const [state, setState] = useState<{ kind: "idle" | "busy" | "error" | "done"; text?: string }>({ kind: "idle" });

  async function run() {
    if (confirm && !window.confirm(confirm)) return;
    if (askReason && !asking) { setAsking(true); setTimeout(() => reason.current?.focus(), 0); return; }
    if (askReason && !reason.current?.value.trim()) { setState({ kind: "error", text: t("Please say why.") }); return; }
    setState({ kind: "busy" });
    const r = await call(endpoint, { method, body: { ...(body ?? {}), ...(askReason ? { [reasonField]: reason.current!.value.trim() } : {}) } });
    if (!r.ok) { setState({ kind: "error", text: errorText(r.data.error, r.data.message) }); return; }
    setState({ kind: "done", text: successText });
    if (successText) toast(successText);
    setAsking(false);
    if (then === "redirect" && redirectTo) router.push(redirectTo); else if (then === "refresh") router.refresh();
  }

  return (
    <span className="stack" style={{ display: "inline-grid" }}>
      {asking ? (
        <span className="field"><label htmlFor={`${endpoint}-reason`}>{reasonLabel ?? t("Reason")}</label>
          <input id={`${endpoint}-reason`} ref={reason} className="input" maxLength={500} /></span>
      ) : null}
      <Button variant={variant} onClick={run} disabled={state.kind === "busy"}>{state.kind === "busy" ? t("Please wait...") : asking ? t("Send") : label}</Button>
      {state.kind === "error" ? <Alert kind="error" title={state.text} /> : null}
      {state.kind === "done" && state.text ? <Alert kind="success" title={state.text} /> : null}
    </span>
  );
}
