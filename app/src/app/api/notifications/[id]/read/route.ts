import { withSession } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { markRead } from "@/lib/notifications";

// Only the recipient can mark a notification read.
export const POST = withSession(async (_req, principal, routeCtx: { params: Promise<{ id: string }> }) => {
  const { id } = await routeCtx.params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ error: "invalid" }, 400);
  return (await markRead(getPool(), principal.personId, id)) ? json({ ok: true }) : json({ error: "not_found" }, 404);
});
