import { withPermission } from "@/lib/authz";
import { threadGet, threadPost } from "@/lib/message-routes";

// Sponsors may join a claim's conversation (they see everything about a student already).
export const GET = withPermission("tickets.handle", threadGet("sponsor"));
export const POST = withPermission("tickets.handle", threadPost("sponsor"));
