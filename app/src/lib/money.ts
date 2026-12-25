/** Money is whole paise everywhere in code and the database; rupees only appear on screen and in forms. */
export const rupees = (n: number): number => Math.round(n * 100);

/** "1,24,000" or "1,500.50" (Indian digit grouping, no symbol): for SMS and receipts, which write "Rs". */
export function rupeesText(paise: number): string {
  const r = paise / 100;
  return r.toLocaleString("en-IN", { minimumFractionDigits: Number.isInteger(r) ? 0 : 2, maximumFractionDigits: 2 });
}

/** "₹1,24,000" or "₹1,500.50", for screens. */
export const formatRupees = (paise: number): string => `₹${rupeesText(paise)}`;
/** "Rs 1,500": the amount as messages (email, SMS) write it, where the ₹ sign may not show. */
export const rsText = (paise: number): string => `Rs ${rupeesText(paise)}`;

/** How money reaches or leaves the trust bank account (donations, payments, returns). There is no cash. */
export const TRANSFER_MODES = ["neft", "rtgs", "imps", "upi", "cheque"] as const;
export type TransferMode = (typeof TRANSFER_MODES)[number];

/** What a form says after the field's name when an amount cannot be used: not rupees with at most 2 decimals, or not above zero. */
export const AMOUNT_PROBLEM = { format: "enter an amount in rupees, at most two decimals", notPositive: "must be more than ₹0" } as const;

/** Rupees typed in a form (up to 2 decimals) to paise, or null when it is not a valid amount. */
export function parseRupees(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  const paise = Math.round(value * 100);
  return Math.abs(value * 100 - paise) < 1e-6 ? paise : null;
}

/** Rupees with two decimals and no separators, as CSV files want them: 150000 paise is "1500.00". */
export const rupeesDecimal = (paise: number): string => (paise / 100).toFixed(2);
