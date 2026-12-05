"use client";
import { useEffect, useRef, useState } from "react";

/** A short message that stays on screen after the list behind it refreshes, and is announced to screen readers. */
export function toast(text: string): void {
  window.dispatchEvent(new CustomEvent("ssdf:toast", { detail: text }));
}

export function Toaster() {
  const [msg, setMsg] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    const on = (e: Event) => {
      setMsg(String((e as CustomEvent).detail));
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setMsg(""), 6000);
    };
    window.addEventListener("ssdf:toast", on);
    return () => window.removeEventListener("ssdf:toast", on);
  }, []);
  return <div className="toast" role="status" aria-live="polite">{msg}</div>;
}
