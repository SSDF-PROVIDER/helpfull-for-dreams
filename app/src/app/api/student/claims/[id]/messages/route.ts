import { withPermission } from "@/lib/authz";
import { threadGet, threadPost } from "@/lib/message-routes";

// A student's own claim: read the conversation with the approver, or add to it.
export const GET = withPermission("claim.submit_and_follow", threadGet("student"));
export const POST = withPermission("claim.submit_and_follow", threadPost("student"));
