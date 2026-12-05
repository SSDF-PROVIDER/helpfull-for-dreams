import { getPool } from "@/lib/db";

export const dynamic = "force-dynamic";

/** Liveness plus a database check, for uptime monitoring and deploys. */
export async function GET() {
  try {
    await getPool().query("SELECT 1");
    return Response.json({ status: "ok" });
  } catch {
    return Response.json({ status: "database_unavailable" }, { status: 503 });
  }
}
