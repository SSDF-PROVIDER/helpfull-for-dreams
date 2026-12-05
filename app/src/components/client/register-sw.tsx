"use client";
import { useEffect } from "react";

/** Registers the service worker (installable app, offline shell). Production only, so development is not cached. */
export function RegisterSW() {
  useEffect(() => {
    if (process.env.NODE_ENV === "production" && "serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => { /* the app works without it */ });
    }
  }, []);
  return null;
}
