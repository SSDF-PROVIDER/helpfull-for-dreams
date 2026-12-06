import { withPermission } from "@/lib/authz";
import { ticketGet, ticketReply } from "@/lib/message-routes";

// One of the student's own requests: read it or add to it.
export const GET = withPermission("claim.submit_and_follow", ticketGet("student"));
export const POST = withPermission("claim.submit_and_follow", ticketReply("student"));
