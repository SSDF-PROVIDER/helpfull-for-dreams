import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * WCAG 2.1 AA colour contrast, checked on the real stylesheet: text needs 4.5:1 (3:1 for large text),
 * and the edges of inputs, buttons and focus rings need 3:1 against what is around them.
 */
const css = readFileSync(path.join(import.meta.dirname, "..", "app", "globals.css"), "utf8");
const token = (name: string): string => {
  const m = new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`).exec(css);
  if (!m) throw new Error(`token --${name} not found`);
  return m[1]!;
};
const lum = (hex: string) => {
  const c = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * c[0]! + 0.7152 * c[1]! + 0.0722 * c[2]!;
};
export const contrast = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m); return (x! + 0.05) / (y! + 0.05); };

describe("contrast maths", () => {
  it("matches the known extremes", () => {
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 0);
    expect(contrast("#777777", "#ffffff")).toBeGreaterThan(4.4);
    expect(contrast("#777777", "#ffffff")).toBeLessThan(4.6);
  });
});

describe("text colours (4.5:1)", () => {
  const pairs: [string, string, string][] = [
    ["ink", "bg", "body text on the page"], ["ink", "surface", "body text on cards"], ["muted", "bg", "secondary text on the page"], ["muted", "surface", "secondary text on cards"],
    ["primary", "surface", "links on cards"], ["primary", "bg", "links on the page"], ["primary-hover", "surface", "hovered links"], ["primary-ink", "primary", "button text"], ["primary-ink", "primary-hover", "hovered button text"],
    ["primary", "primary-soft", "secondary-button text on its hover"], ["danger", "danger-soft", "error messages"], ["danger", "surface", "error text on cards"], ["warn", "warn-soft", "warnings"],
    ["ok", "ok-soft", "success messages"], ["info", "info-soft", "notes"], ["ink", "primary-soft", "table headers"], ["primary-ink", "danger", "danger button text"],
  ];
  it.each(pairs)("%s on %s (%s)", (fg, bg) => expect(contrast(token(fg), token(bg))).toBeGreaterThanOrEqual(4.5));
  it("the navigation pill: text on the active item and on hover", () => {
    expect(contrast(token("ink"), token("primary-soft"))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(token("primary-ink"), token("primary"))).toBeGreaterThanOrEqual(4.5);
  });
});

describe("edges and focus (3:1)", () => {
  it("input and button borders can be seen against the card and the page", () => {
    expect(contrast(token("field-border"), token("surface"))).toBeGreaterThanOrEqual(3);
    expect(contrast(token("field-border"), token("bg"))).toBeGreaterThanOrEqual(3);
  });
  it("the focus ring can be seen against the card and the page", () => {
    expect(contrast(token("focus"), token("surface"))).toBeGreaterThanOrEqual(3);
    expect(contrast(token("focus"), token("bg"))).toBeGreaterThanOrEqual(3);
  });
});

describe("touch and reading sizes", () => {
  it("the smallest tap target is 48px and form text is at least 16px (no zoom-in on phones)", () => {
    expect(css).toMatch(/--tap:\s*3rem/);
    expect(css).toMatch(/\.input[^}]*font-size:\s*1rem/);
    expect(css).toMatch(/body\s*\{[^}]*font:\s*1rem/);
  });
  it("respects reduced motion and has a visible focus style", () => {
    expect(css).toContain("prefers-reduced-motion: reduce");
    expect(css).toMatch(/:focus-visible\s*\{[^}]*outline:\s*3px/);
  });
});
