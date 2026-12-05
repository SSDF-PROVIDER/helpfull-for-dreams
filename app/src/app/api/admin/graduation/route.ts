import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";
import { graduationReviewList } from "@/lib/lifecycle";

// The list shown before each rollover: students whose last year this is. Admin only.
export const GET = withPermission("student.edit_record", async () => json(await graduationReviewList(getPool())), { stepUp: true });
