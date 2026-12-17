"use client";
import { useState } from "react";
import { t } from "@/i18n";
import { Alert, Button } from "@/components/ui";
import { errorText } from "./messages";
import { useStepUp } from "./step-up";

const filenameOf = (res: Response, fallback: string) => /filename="([^"]+)"/.exec(res.headers.get("content-disposition") ?? "")?.[1] ?? fallback;

/**
 * Downloads a file (a bank batch, a receipt). Files with full account numbers need a fresh authenticator code:
 * when the server asks for one, the code is asked for and the download tried again once.
 */
export function DownloadButton({ href, label, filename = "download", variant = "secondary" }: { href: string; label: string; filename?: string; variant?: "primary" | "secondary" | "ghost" }) {
  const askStepUp = useStepUp();
  const [state, setState] = useState<{ kind: "idle" | "busy" | "error"; text?: string }>({ kind: "idle" });

  async function go() {
    setState({ kind: "busy" });
    let res = await fetch(href);
    if (res.status === 403) {
      const body = (await res.clone().json().catch(() => ({}))) as { error?: string };
      if (body.error === "step_up_required" && (await askStepUp())) res = await fetch(href);
    }
    if (!res.ok) {
      const body = (await res.json().catch(() => ({}))) as { error?: string; message?: string };
      return setState({ kind: "error", text: errorText(body.error, body.message) });
    }
    const url = URL.createObjectURL(await res.blob());
    const a = document.createElement("a");
    a.href = url; a.download = filenameOf(res, filename);
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setState({ kind: "idle" });
  }

  return (
    <span className="stack" style={{ display: "inline-grid" }}>
      <Button variant={variant} onClick={go} disabled={state.kind === "busy"}>{state.kind === "busy" ? t("Please wait...") : label}</Button>
      {state.kind === "error" ? <Alert kind="error" title={state.text} /> : null}
    </span>
  );
}
