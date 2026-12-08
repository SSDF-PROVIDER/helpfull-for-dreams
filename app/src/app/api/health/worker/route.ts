import { getPool } from "@/lib/db";
import { workerHealth } from "@/lib/monitoring";

export const dynamic = "force-dynamic";

/**
 * For the uptime monitor (issue #80): 200 while the job worker is running, 503 once no job has started for a while. The worker
 * sends every reminder and alert, so it cannot report its own stop; this lets an outside monitor do it. Says nothing else.
 */
export async function GET() {
  try {
    const w = await workerHealth(getPool());
    return Response.json({ status: w.ok ? "ok" : "worker_stopped" }, { status: w.ok ? 200 : 503 });
  } catch {
    return Response.json({ status: "database_unavailable" }, { status: 503 });
  }
}
