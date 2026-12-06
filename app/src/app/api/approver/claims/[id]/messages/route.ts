import { withPermission } from "@/lib/authz";
import { threadGet, threadPost } from "@/lib/message-routes";

// The approver of a claim talks to its student here (contact details are hidden from approvers). Waits for the confidentiality agreement.
export const GET = withPermission("claim.decide", threadGet("approver"));
export const POST = withPermission("claim.decide", threadPost("approver"));
