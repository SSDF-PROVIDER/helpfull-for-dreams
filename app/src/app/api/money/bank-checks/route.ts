import { withPermission } from "@/lib/authz";
import { bankChecks } from "@/lib/bank";
import { getPool } from "@/lib/db";
import { json } from "@/lib/http";

// Bank details waiting for a sponsor, with the full number to add as a beneficiary in net banking.
export const GET = withPermission("student.view_contact_and_full_bank", async () => json({ checks: await bankChecks(getPool()) }));
