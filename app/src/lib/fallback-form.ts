import { z } from "zod";
import type { FallbackInput } from "./fallback";

const fields = z.object({
  name: z.string().min(1).max(120), passingYear: z.coerce.number().int(), mobile: z.string().min(5).max(20),
  email: z.string().max(200).default(""), password: z.string().max(200), proofType: z.string().max(20),
});

/** Reads the multipart form for the fallback routes. Returns null when it is malformed. */
export async function readFallbackForm(req: Request, extraNames: string[]) {
  let form: FormData;
  try { form = await req.formData(); } catch { return null; }
  const file = form.get("file"), back = form.get("back");
  if (!(file instanceof File)) return null;
  const raw: Record<string, string> = {};
  for (const [k, v] of form.entries()) if (typeof v === "string") raw[k] = v;
  const parsed = fields.safeParse(raw);
  if (!parsed.success) return null;
  const extra: Record<string, string | undefined> = {};
  for (const n of extraNames) extra[n] = raw[n];
  if (extraNames.some((n) => !extra[n])) return null;
  return { fields: parsed.data as Omit<FallbackInput, "studentId" | "file">, extra, file: Buffer.from(await file.arrayBuffer()), back: back instanceof File ? Buffer.from(await back.arrayBuffer()) : null };
}
