// The founder sign-off pack (requirements v1.1, section 11), built from the code so it never goes stale.
//   npm run signoff            writes ../plan-v0/signoff/*.md (the schema needs DATABASE_URL, migrated)
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import pg from "pg";
import { countTests, instalmentExample, schemaDoc, screenOf, screensList, traceabilityMatrix } from "../src/lib/signoff";
import type { Column, Screen } from "../src/lib/signoff";

const OUT = "../plan-v0/signoff";
mkdirSync(OUT, { recursive: true });
const write = (name: string, text: string) => { writeFileSync(join(OUT, name), text); console.log(`wrote ${join(OUT, name)}`); };

// 1. Requirements to tests.
const testDirs = ["src/lib/__tests__", "src/components/__tests__"];
const counts = new Map<string, number>();
for (const dir of testDirs) for (const f of readdirSync(dir)) if (f.endsWith(".test.ts") || f.endsWith(".test.tsx")) counts.set(f, countTests(readFileSync(join(dir, f), "utf8")));
write("traceability.md", traceabilityMatrix(counts));

// 2. The worked example, from the function that splits real payments.
write("instalment-example.md", instalmentExample());

// 3. Every screen.
const screens: Screen[] = [];
const walk = (dir: string) => {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) { if (f !== "api") walk(p); }
    else if (f === "page.tsx") screens.push(screenOf(relative("src/app", dir).split("/").filter((x) => !x.startsWith("(")).join("/"), readFileSync(p, "utf8")));
  }
};
walk("src/app");
write("screens.md", screensList(screens));

// 4. The schema, from the database.
if (process.env.DATABASE_URL) {
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  const { rows } = await db.query<{ table_name: string; column_name: string; data_type: string; is_nullable: string }>(
    `SELECT c.table_name, c.column_name, c.data_type, c.is_nullable FROM information_schema.columns c
       JOIN information_schema.tables t ON t.table_schema = c.table_schema AND t.table_name = c.table_name AND t.table_type = 'BASE TABLE'
      WHERE c.table_schema = 'public' ORDER BY c.table_name, c.ordinal_position`);
  await db.end();
  write("schema.md", schemaDoc(rows.map((r): Column => ({ table: r.table_name, column: r.column_name, type: r.data_type, nullable: r.is_nullable === "YES" }))));
} else console.log("DATABASE_URL is not set: schema.md not written");
