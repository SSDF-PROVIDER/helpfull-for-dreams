// Minimal forward-only SQL migration runner. Each file in db/migrations runs
// once, inside a transaction, in filename order. Stores the environment name
// on first run (see src/lib/startup-check.ts).
import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";
import pg from "pg";

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "db", "migrations");
const { DATABASE_URL, APP_ENV } = process.env;
if (!DATABASE_URL || !APP_ENV) {
  console.error("DATABASE_URL and APP_ENV are required");
  process.exit(1);
}

const client = new pg.Client({ connectionString: DATABASE_URL });
await client.connect();
try {
  await client.query(
    "CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())",
  );
  const done = new Set((await client.query("SELECT name FROM schema_migrations")).rows.map((r) => r.name));
  const files = (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort();
  for (const f of files) {
    if (done.has(f)) continue;
    const sql = await readFile(path.join(dir, f), "utf8");
    await client.query("BEGIN");
    try {
      await client.query(sql);
      await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [f]);
      await client.query("COMMIT");
      console.log(`applied ${f}`);
    } catch (e) {
      await client.query("ROLLBACK");
      throw e;
    }
  }
  // Tag the database with its environment on first run; refuse a mismatch afterwards.
  const stored = (await client.query("SELECT value FROM app_meta WHERE key = 'env'")).rows[0]?.value;
  if (!stored) await client.query("INSERT INTO app_meta (key, value) VALUES ('env', $1)", [APP_ENV]);
  else if (stored !== APP_ENV) throw new Error(`Database is tagged "${stored}" but APP_ENV is "${APP_ENV}"`);
  console.log("migrations up to date");
} finally {
  await client.end();
}
