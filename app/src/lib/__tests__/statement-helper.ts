import type { Pool } from "pg";
import { expectedStatementBalance } from "../statements";
import { istDate } from "../time";

export type StatementRow = { dir: "debit" | "credit"; paise: number; ref?: string; narration?: string; date?: string };

/** The reconciliation difference two sponsors signed off last (other test files may have left one). */
export const acceptedDifference = async (db: Pool) =>
  Number((await db.query("SELECT accepted_difference_paise AS a FROM bank_statement_imports ORDER BY period_to DESC, uploaded_at DESC LIMIT 1")).rows[0]?.a ?? 0);

/**
 * A net-banking statement CSV. By default it starts from what the app expects the bank to hold now (plus any signed-off
 * difference), so a statement whose lines all match reconciles. Each file is new to the importer (its first line).
 */
export async function statementFile(db: Pool, rows: StatementRow[], opening?: number): Promise<Buffer> {
  let bal = opening ?? (await expectedStatementBalance(db)).expectedBalancePaise + await acceptedDifference(db);
  const rs = (p: number) => (p / 100).toFixed(2);
  const lines = [`Statement ${Math.random()}`, "Date,Narration,Chq./Ref.No.,Withdrawal Amt.,Deposit Amt.,Closing Balance"];
  for (const r of rows) {
    bal += r.dir === "credit" ? r.paise : -r.paise;
    const [y, m, d] = (r.date ?? istDate(new Date())).split("-");
    lines.push(`${d}/${m}/${y},"${r.narration ?? "TRANSFER"}",${r.ref ?? ""},${r.dir === "debit" ? rs(r.paise) : ""},${r.dir === "credit" ? rs(r.paise) : ""},${rs(bal)}`);
  }
  return Buffer.from(`${lines.join("\n")}\n`);
}
