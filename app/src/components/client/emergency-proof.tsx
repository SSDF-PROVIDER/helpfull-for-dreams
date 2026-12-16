"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { t } from "@/i18n";
import { Alert, Button, FileField } from "@/components/ui";
import { errorText } from "./messages";
import { toast } from "./toast";

/** The student sends proof (a bill, a report or a letter: a picture or a PDF) for their emergency claim, after submitting it. */
export function EmergencyProofForm({ claimId, more = false }: { claimId: string; more?: boolean }) {
  const router = useRouter();
  const [state, setState] = useState<{ kind: "idle" | "busy" | "error"; text?: string }>({ kind: "idle" });

  async function send(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const data = new FormData(form);
    if (!(data.get("file") instanceof File) || (data.get("file") as File).size === 0) return setState({ kind: "error", text: t("Choose a photo or PDF first.") });
    setState({ kind: "busy" });
    const res = await fetch(`/api/student/claims/${claimId}/emergency-proof`, { method: "POST", body: data });
    const body = (await res.json().catch(() => ({}))) as { checking?: boolean; error?: string; message?: string };
    if (!res.ok) return setState({ kind: "error", text: errorText(body.error, body.message) });
    form.reset();
    setState({ kind: "idle" });
    toast(body.checking ? t("Added. It is being checked.") : t("Proof sent."));
    router.refresh();
  }

  return (
    <form method="post" onSubmit={send} className="stack">
      {state.kind === "error" ? <Alert kind="error" title={state.text} /> : null}
      <FileField label={more ? t("Send more proof or another page") : t("Photo or PDF of your proof")} name="file" required />
      <div><Button type="submit" disabled={state.kind === "busy"}>{state.kind === "busy" ? t("Please wait...") : t("Send proof")}</Button></div>
    </form>
  );
}
