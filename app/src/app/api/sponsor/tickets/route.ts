import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { sponsorTickets } from "@/lib/tickets";

// The sponsors' tickets: open first, oldest response date first.
export const GET = withPermission("tickets.handle", async () => json({ tickets: await sponsorTickets(getPool()) }));
