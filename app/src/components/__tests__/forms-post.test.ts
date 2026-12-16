import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// If the page's script fails to load, a form without method="post" is sent by the browser as GET:
// every field, passwords and codes included, lands in the address bar, history and server logs.
describe("client forms", () => {
  const dir = join(__dirname, "..", "client");
  for (const f of readdirSync(dir).filter((n) => n.endsWith(".tsx"))) {
    it(`${f}: every form is method="post"`, () => {
      const forms = readFileSync(join(dir, f), "utf8").match(/<form\b[^>]*>/g) ?? [];
      for (const tag of forms) expect(tag).toContain('method="post"');
    });
  }
});
