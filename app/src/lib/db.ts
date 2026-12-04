import { Pool } from "pg";
import { parseEnv } from "./env";

let pool: Pool | undefined;

export function getPool(): Pool {
  if (!pool) {
    pool = new Pool({ connectionString: parseEnv().DATABASE_URL, max: 10 });
  }
  return pool;
}

/** Reads the environment name the database was created for. */
export async function readStoredEnv(p: Pool = getPool()): Promise<string | null> {
  const r = await p.query<{ value: string }>("SELECT value FROM app_meta WHERE key = 'env'");
  return r.rows[0]?.value ?? null;
}
