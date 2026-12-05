import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const ROOT = path.join(import.meta.dirname, "..");
const CALL = /\b(?:t|tr)\(\s*(["'])((?:\\.|(?!\1)[^\\\n])*)\1/g;

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = path.join(dir, n);
    if (n === "__tests__" || n === "node_modules") return [];
    return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(n) && !/extract\.ts$/.test(n) ? [p] : [];
  });
}

/** Every English string written as t("...") or tr("...") in the source, once each. */
export function extractStrings(root = ROOT): string[] {
  const found = new Set<string>();
  for (const f of files(root)) {
    for (const m of readFileSync(f, "utf8").matchAll(CALL)) found.add(m[2]!.replace(/\\(["'])/g, "$1"));
  }
  return [...found].sort();
}
