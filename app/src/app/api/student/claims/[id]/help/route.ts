import { withPermission } from "@/lib/authz";
import { helpPost } from "@/lib/message-routes";

// The Help button on a claim: opens a request that the sponsors answer.
export const POST = withPermission("claim.submit_and_follow", helpPost);
