import { withPermission } from "@/lib/authz";
import { myTickets } from "@/lib/message-routes";

// The student's own help requests.
export const GET = withPermission("claim.submit_and_follow", myTickets);
