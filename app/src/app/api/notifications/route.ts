import { withSession } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { listInbox, unreadCount } from "@/lib/notifications";

// The signed-in person's in-app notifications (newest first).
export const GET = withSession(async (req, principal) => {
  const unreadOnly = new URL(req.url).searchParams.get("unread") === "1";
  const db = getPool();
  return json({ unread: await unreadCount(db, principal.personId), items: await listInbox(db, principal.personId, { unreadOnly }) });
});
