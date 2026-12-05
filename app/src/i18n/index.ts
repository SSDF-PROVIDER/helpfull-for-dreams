/**
 * Translation. English text IS the key: write t("Sign in") and a translation catalogue maps it to another
 * language later; with no translation the English shows. Values go in as {name}. `npm run i18n:extract`
 * lists every string that needs translating. English only for now; Tamil is planned after the pilot.
 */
export type Locale = "en" | "ta";
export const LOCALES: readonly Locale[] = ["en", "ta"];
export const DEFAULT_LOCALE: Locale = "en";

// A catalogue maps the English text to its translation. Add src/i18n/ta.ts and register it here.
const catalogues: Record<Locale, Record<string, string>> = { en: {}, ta: {} };

export function register(locale: Locale, messages: Record<string, string>): void {
  catalogues[locale] = { ...catalogues[locale], ...messages };
}

export function t(text: string, vars: Record<string, string | number> = {}, locale: Locale = DEFAULT_LOCALE): string {
  const template = catalogues[locale][text] ?? text;
  return template.replace(/\{(\w+)\}/g, (_m, k: string) => (k in vars ? String(vars[k]) : `{${k}}`));
}

/** Marks a fixed string for translation where it is written (for example in a table of messages); call t(value) where it is shown. */
export const tr = (text: string): string => text;
