import { withPermission } from "@/lib/authz";
import { ticketClose } from "@/lib/message-routes";

// Close a request for good.
export const POST = withPermission("tickets.handle", ticketClose);
