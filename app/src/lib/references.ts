import type { Db } from "./db-types";

/**
 * Reference numbers (plan section 9): SSDF-2026-000123 (claim), PAY-2026-0981, TOP-2026-0042 (donation),
 * RET-2026-0007, WO-2026-0003. One counter per kind and year, taken inside the caller's transaction.
 * A number is only ever used once: the counter can only go up (the database enforces it), and two
 * concurrent callers are serialised by the counter row. If the caller's transaction rolls back, the
 * number was never visible to anyone and is simply taken again.
 */
export const REFERENCE_KINDS = {
  claim: { prefix: "SSDF", width: 6 },
  payment: { prefix: "PAY", width: 4 },
  donation: { prefix: "TOP", width: 4 },
  return: { prefix: "RET", width: 4 },
  writeoff: { prefix: "WO", width: 4 },
  refund: { prefix: "REF", width: 4 },
  batch: { prefix: "BAT", width: 4 },
} as const;
export type ReferenceKind = keyof typeof REFERENCE_KINDS;

/** The calendar year in India, which is what people see on a reference (plan: deadlines in Asia/Kolkata). */
export function referenceYear(now: Date): number {
  return Number(new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric" }).format(now));
}

export function formatReference(kind: ReferenceKind, year: number, seq: number): string {
  const { prefix, width } = REFERENCE_KINDS[kind];
  return `${prefix}-${year}-${String(seq).padStart(width, "0")}`;
}

export function parseReference(ref: string): { kind: ReferenceKind; year: number; seq: number } | null {
  const m = /^([A-Z]+)-(\d{4})-(\d+)$/.exec(ref.trim().toUpperCase());
  if (!m) return null;
  const kind = (Object.keys(REFERENCE_KINDS) as ReferenceKind[]).find((k) => REFERENCE_KINDS[k].prefix === m[1]);
  if (!kind || m[3]!.length < REFERENCE_KINDS[kind].width) return null;
  return { kind, year: Number(m[2]), seq: Number(m[3]) };
}

/** Takes the next number. Call inside the same transaction that stores the record. */
export async function nextReference(db: Db, kind: ReferenceKind, now = new Date()): Promise<string> {
  const year = referenceYear(now);
  const { rows } = await db.query<{ last_value: number }>(
    `INSERT INTO reference_counters (kind, year, last_value) VALUES ($1, $2, 1)
     ON CONFLICT (kind, year) DO UPDATE SET last_value = reference_counters.last_value + 1
     RETURNING last_value`,
    [kind, year],
  );
  return formatReference(kind, year, rows[0]!.last_value);
}
