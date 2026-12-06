import { withPermission } from "@/lib/authz";
import { waitingForSponsors } from "@/lib/message-routes";

// What still needs answering, soonest due first.
export const GET = withPermission("tickets.handle", waitingForSponsors);
