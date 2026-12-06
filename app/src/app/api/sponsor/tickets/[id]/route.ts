import { withPermission } from "@/lib/authz";
import { ticketGet, ticketReply } from "@/lib/message-routes";

// Read a student's help request and answer it.
export const GET = withPermission("tickets.handle", ticketGet("sponsor"));
export const POST = withPermission("tickets.handle", ticketReply("sponsor"));
