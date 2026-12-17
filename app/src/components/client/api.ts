"use client";
import { useStepUp } from "./step-up";

export interface ApiResult<T = Record<string, unknown>> { ok: boolean; status: number; data: T & { error?: string; message?: string; problems?: string[]; details?: string[] } }

/** POST/GET helper: sends JSON (or text, or a multipart form with files), and when the server asks for a fresh authenticator code it asks and retries once. */
export function useApi() {
  const askStepUp = useStepUp();
  return async function call<T = Record<string, unknown>>(url: string, init: { method?: string; body?: unknown; raw?: string; form?: FormData } = {}): Promise<ApiResult<T>> {
    const send = async () => {
      const res = init.form !== undefined
        ? await fetch(url, { method: init.method ?? "POST", body: init.form }) // the browser sets the multipart boundary
        : await fetch(url, {
          method: init.method ?? "POST",
          headers: init.raw !== undefined ? { "content-type": "text/csv" } : { "content-type": "application/json" },
          body: init.raw !== undefined ? init.raw : init.body === undefined ? undefined : JSON.stringify(init.body),
        });
      const data = (await res.json().catch(() => ({}))) as ApiResult<T>["data"];
      return { ok: res.ok, status: res.status, data };
    };
    let r = await send();
    if (r.status === 403 && r.data.error === "step_up_required" && (await askStepUp())) r = await send();
    return r;
  };
}
