import { withPermission } from "@/lib/authz";
import { getPool } from "@/lib/db";
import { ownCard } from "@/lib/fallback";
import { domainErrorResponse } from "@/lib/route-errors";
import { json } from "@/lib/http";

// The ID card the signed-in student sent at sign-up. Always their own: no ID is taken from the request.
export const GET = withPermission("student.view_proof_image", async (_req, { principal }) => {
  if (!principal.roles.includes("student")) return json({ error: "forbidden" }, 403); // admins use /api/admin/fallback
  try {
    const card = await ownCard(getPool(), principal.personId);
    if (!card) return json({ error: "not_found" }, 404);
    return new Response(new Uint8Array(card.bytes), { headers: { "Content-Type": card.mime, "Cache-Control": "no-store", "Content-Disposition": `inline; filename="my-id-card.${card.mime === "application/pdf" ? "pdf" : card.mime === "image/png" ? "png" : "jpg"}"`, "X-Content-Type-Options": "nosniff" } });
  } catch (e) {
    return domainErrorResponse(e);
  }
});
