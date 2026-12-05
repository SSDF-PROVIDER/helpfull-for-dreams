import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { DEV_INDEX_KEY, DEV_MASTER_KEY } from "../dev-keys";
import { ENV_KEYS, parseEnv } from "../env";
import { environmentProblems } from "../startup-check";

/**
 * The development keys and settings have to be written out as plain text in files that are not code (.env.example,
 * docker compose, the CI workflow). These tests keep those copies equal to the code, so none of them can drift.
 */
const appDir = path.join(import.meta.dirname, "..", "..", ".."); // wherever the app folder is
const root = path.join(appDir, ".."); // the repository
const envExample = readFileSync(path.join(appDir, ".env.example"), "utf8");

/** The settings in .env.example that are switched on (not commented out). */
function activeSettings(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const m = /^([A-Z][A-Z0-9_]*)=([^#]*?)\s*(#.*)?$/.exec(line);
    if (m) out[m[1]!] = m[2]!;
  }
  return out;
}
const valuesOf = (text: string, key: string): string[] => [...text.matchAll(new RegExp(`^\\s*${key}[:=]\\s*([A-Za-z0-9+/=]+)`, "gm"))].map((m) => m[1]!);

describe(".env.example", () => {
  it("is a working development configuration: it parses, and passes the environment rules", () => {
    const env = parseEnv(activeSettings(envExample));
    expect(env.APP_ENV).toBe("development");
    expect(environmentProblems(env)).toEqual([]);
  });
  it("mentions every setting the app reads, switched on or as a commented example", () => {
    for (const key of ENV_KEYS) expect(envExample, key).toMatch(new RegExp(`^#?${key}=`, "m"));
  });
  it("uses exactly the development keys defined in code (so production, which refuses them, can never start from it)", () => {
    const s = activeSettings(envExample);
    expect(s.MASTER_KEY).toBe(DEV_MASTER_KEY);
    expect(s.INDEX_KEY).toBe(DEV_INDEX_KEY);
  });
});

// Skipped when the app is run without the rest of the repository. The files are read inside the tests, never while collecting them.
const composeFile = path.join(root, "docker-compose.yml"), ciFile = path.join(root, ".github", "workflows", "ci.yml");
describe.skipIf(!existsSync(composeFile) || !existsSync(ciFile))("docker compose and CI", () => {
  it.each([["docker-compose.yml", composeFile], [".github/workflows/ci.yml", ciFile]])("%s uses only the development keys from code", (_name, file) => {
    const text = readFileSync(file, "utf8");
    const master = valuesOf(text, "MASTER_KEY"), index = valuesOf(text, "INDEX_KEY");
    expect(master.length).toBeGreaterThan(0);
    expect(index.length).toBeGreaterThan(0);
    expect(new Set(master)).toEqual(new Set([DEV_MASTER_KEY]));
    expect(new Set(index)).toEqual(new Set([DEV_INDEX_KEY]));
  });
  it("compose runs every service in the development environment with the fake providers", () => {
    const compose = readFileSync(composeFile, "utf8");
    expect(valuesOf(compose, "APP_ENV").every((v) => v === "development")).toBe(true);
    expect(valuesOf(compose, "SMS_PROVIDER").every((v) => v === "fake")).toBe(true);
  });
});
