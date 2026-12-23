import { withPermission } from "@/lib/authz";
import { answerPost } from "@/lib/message-routes";

// The student answers the approver's question: the claim goes back into review.
export const POST = withPermission("claim.submit_and_follow", answerPost);
